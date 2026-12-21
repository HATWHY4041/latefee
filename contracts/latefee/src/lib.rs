#![no_std]
//! LateFee: flight delay cover that pays by the minute.
//!
//! * Underwriters deposit a stablecoin into one shared pool and receive shares.
//! * The operator lists a flight with a premium, a per-minute rate, a grace
//!   period and a cap.
//! * A traveler buys a policy. The pool must be able to cover the cap of every
//!   live policy at all times, so cover is only sold while there is free capital.
//! * Independent attestors report the actual arrival time (or a cancellation).
//!   The flight is final only when a quorum of attestors agree within a
//!   tolerance window; the median of the agreeing reports is used.
//! * Anyone (usually the keeper) can then settle policies. The payout is
//!   `min(cap, (minutes_late - grace) * rate)`, or the full cap for a
//!   cancellation. No claim forms.
//! * If the attestors never agree before the oracle deadline, the flight is
//!   voided and every traveler gets the premium back.

mod math;
mod storage;
#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, Env, Symbol, Vec,
};

use storage::*;

pub use math::{payout_for, pick_consensus};

/// Most policies one flight may carry, so a whole flight settles in one call.
pub const MAX_POLICIES_PER_FLIGHT: u32 = 100;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidConfig = 3,
    InvalidAmount = 4,
    FlightExists = 5,
    FlightNotFound = 6,
    InvalidFlightTerms = 7,
    SalesClosed = 8,
    InsufficientCapital = 9,
    FlightFull = 10,
    NotAnAttestor = 11,
    FlightNotOpen = 12,
    ArrivalInFuture = 13,
    AlreadyAttested = 14,
    PolicyNotFound = 15,
    PolicyNotActive = 16,
    FlightNotFinal = 17,
    TooEarlyToVoid = 18,
    InsufficientShares = 19,
    WithdrawExceedsFree = 20,
    BeforeSalesClose = 21,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    /// Stablecoin used for premiums, deposits and payouts (a SEP-41 token).
    pub token: Address,
    pub attestors: Vec<Address>,
    /// How many attestors must agree before a flight is final.
    pub quorum: u32,
    /// Largest spread (seconds) between agreeing arrival reports.
    pub tolerance_secs: u64,
    /// Seconds after scheduled arrival before an unsettled flight can be voided.
    pub oracle_timeout_secs: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FlightStatus {
    /// Cover can be bought until `sales_close`, then waits for attestors.
    Open,
    /// Final: landed at this unix time (median of the agreeing reports).
    Landed(u64),
    /// Final: a quorum reported the flight cancelled.
    Cancelled,
    /// Attestors never agreed in time. Premiums are refunded.
    Void,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FlightTerms {
    /// Unix time the flight is scheduled to land.
    pub scheduled_arrival: u64,
    /// Unix time after which no more cover is sold (normally before departure).
    pub sales_close: u64,
    /// Price of one policy, in token units.
    pub premium: i128,
    /// Paid per full minute of delay after the grace period.
    pub rate_per_min: i128,
    /// Minutes of delay that pay nothing.
    pub grace_mins: u32,
    /// Most one policy can pay (also the payout for a cancellation).
    pub cap: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Flight {
    pub id: Symbol,
    pub terms: FlightTerms,
    pub status: FlightStatus,
    pub policies: u32,
    pub settled: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PolicyState {
    Active,
    /// Settled; the amount paid (0 if the flight was on time).
    Paid(i128),
    /// Flight voided; premium returned.
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub id: u64,
    pub flight: Symbol,
    pub holder: Address,
    pub terms: FlightTerms,
    pub state: PolicyState,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Report {
    Arrived(u64),
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PoolState {
    /// Tokens the pool owns (deposits + premiums - payouts - withdrawals - refunds).
    pub assets: i128,
    /// Sum of caps of live policies. Never paid out to underwriters.
    pub reserved: i128,
    pub total_shares: i128,
}

// ---------- events ----------

#[contractevent(topics = ["flight_listed"])]
pub struct FlightListed {
    #[topic]
    pub flight: Symbol,
    pub scheduled_arrival: u64,
    pub premium: i128,
    pub rate_per_min: i128,
    pub cap: i128,
}

#[contractevent(topics = ["cover_bought"])]
pub struct CoverBought {
    #[topic]
    pub flight: Symbol,
    #[topic]
    pub holder: Address,
    pub policy: u64,
    pub premium: i128,
}

#[contractevent(topics = ["attested"])]
pub struct Attested {
    #[topic]
    pub flight: Symbol,
    #[topic]
    pub attestor: Address,
    pub report: Report,
}

#[contractevent(topics = ["flight_final"])]
pub struct FlightFinal {
    #[topic]
    pub flight: Symbol,
    pub status: FlightStatus,
}

#[contractevent(topics = ["paid"])]
pub struct PolicyPaid {
    #[topic]
    pub flight: Symbol,
    #[topic]
    pub holder: Address,
    pub policy: u64,
    pub amount: i128,
    pub minutes_late: u64,
}

#[contractevent(topics = ["refunded"])]
pub struct PolicyRefunded {
    #[topic]
    pub flight: Symbol,
    #[topic]
    pub holder: Address,
    pub policy: u64,
    pub amount: i128,
}

#[contractevent(topics = ["deposit"])]
pub struct Deposited {
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub shares: i128,
}

#[contractevent(topics = ["withdraw"])]
pub struct Withdrawn {
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub shares: i128,
}

#[contract]
pub struct LateFee;

#[contractimpl]
impl LateFee {
    /// One-time setup.
    pub fn __constructor(env: Env, config: Config) {
        validate_config(&env, &config);
        set_config(&env, &config);
        set_pool(
            &env,
            &PoolState {
                assets: 0,
                reserved: 0,
                total_shares: 0,
            },
        );
    }

    // ----- admin -----

    /// Replace the attestor set or the oracle parameters. Token and admin stay.
    pub fn update_oracle(
        env: Env,
        attestors: Vec<Address>,
        quorum: u32,
        tolerance_secs: u64,
        oracle_timeout_secs: u64,
    ) {
        let mut cfg = get_config(&env);
        cfg.admin.require_auth();
        cfg.attestors = attestors;
        cfg.quorum = quorum;
        cfg.tolerance_secs = tolerance_secs;
        cfg.oracle_timeout_secs = oracle_timeout_secs;
        validate_config(&env, &cfg);
        set_config(&env, &cfg);
    }

    /// List a flight that can be covered.
    pub fn list_flight(env: Env, flight: Symbol, terms: FlightTerms) {
        let cfg = get_config(&env);
        cfg.admin.require_auth();
        if has_flight(&env, &flight) {
            panic_with_error!(&env, Error::FlightExists);
        }
        let now = env.ledger().timestamp();
        if terms.premium <= 0
            || terms.rate_per_min <= 0
            || terms.cap <= 0
            || terms.cap < terms.premium
            || terms.sales_close > terms.scheduled_arrival
            || terms.sales_close <= now
        {
            panic_with_error!(&env, Error::InvalidFlightTerms);
        }
        let f = Flight {
            id: flight.clone(),
            terms: terms.clone(),
            status: FlightStatus::Open,
            policies: 0,
            settled: 0,
        };
        set_flight(&env, &f);
        set_flight_policies(&env, &flight, &Vec::new(&env));
        add_listed_flight(&env, &flight);
        FlightListed {
            flight,
            scheduled_arrival: terms.scheduled_arrival,
            premium: terms.premium,
            rate_per_min: terms.rate_per_min,
            cap: terms.cap,
        }
        .publish(&env);
    }

    // ----- underwriters -----

    /// Add capital to the pool. Returns the shares minted.
    pub fn deposit(env: Env, provider: Address, amount: i128) -> i128 {
        provider.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let cfg = get_config(&env);
        let mut pool = get_pool(&env);
        let shares = math::shares_for_deposit(amount, pool.assets, pool.total_shares);
        if shares <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        token::TokenClient::new(&env, &cfg.token).transfer(
            &provider,
            &env.current_contract_address(),
            &amount,
        );
        pool.assets += amount;
        pool.total_shares += shares;
        set_pool(&env, &pool);
        set_shares(&env, &provider, get_shares(&env, &provider) + shares);
        Deposited {
            provider,
            amount,
            shares,
        }
        .publish(&env);
        shares
    }

    /// Burn shares for tokens. Only free capital (not reserved for live
    /// policies) can leave the pool. Returns the amount paid out.
    pub fn withdraw(env: Env, provider: Address, shares: i128) -> i128 {
        provider.require_auth();
        if shares <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let held = get_shares(&env, &provider);
        if shares > held {
            panic_with_error!(&env, Error::InsufficientShares);
        }
        let cfg = get_config(&env);
        let mut pool = get_pool(&env);
        let amount = math::assets_for_shares(shares, pool.assets, pool.total_shares);
        if amount > pool.assets - pool.reserved {
            panic_with_error!(&env, Error::WithdrawExceedsFree);
        }
        pool.assets -= amount;
        pool.total_shares -= shares;
        set_pool(&env, &pool);
        set_shares(&env, &provider, held - shares);
        token::TokenClient::new(&env, &cfg.token).transfer(
            &env.current_contract_address(),
            &provider,
            &amount,
        );
        Withdrawn {
            provider,
            amount,
            shares,
        }
        .publish(&env);
        amount
    }

    // ----- travelers -----

    /// Buy one policy on a flight. Returns the policy id.
    pub fn buy(env: Env, holder: Address, flight: Symbol) -> u64 {
        holder.require_auth();
        let cfg = get_config(&env);
        let mut f = load_flight(&env, &flight);
        if f.status != FlightStatus::Open || env.ledger().timestamp() >= f.terms.sales_close {
            panic_with_error!(&env, Error::SalesClosed);
        }
        if f.policies >= MAX_POLICIES_PER_FLIGHT {
            panic_with_error!(&env, Error::FlightFull);
        }
        let mut pool = get_pool(&env);
        // The premium joins the pool, then the cap must fit in free capital.
        if pool.assets + f.terms.premium - pool.reserved < f.terms.cap {
            panic_with_error!(&env, Error::InsufficientCapital);
        }
        token::TokenClient::new(&env, &cfg.token).transfer(
            &holder,
            &env.current_contract_address(),
            &f.terms.premium,
        );
        pool.assets += f.terms.premium;
        pool.reserved += f.terms.cap;
        set_pool(&env, &pool);

        let id = next_policy_id(&env);
        let p = Policy {
            id,
            flight: flight.clone(),
            holder: holder.clone(),
            terms: f.terms.clone(),
            state: PolicyState::Active,
        };
        set_policy(&env, &p);
        let mut ids = get_flight_policies(&env, &flight);
        ids.push_back(id);
        set_flight_policies(&env, &flight, &ids);
        add_holder_policy(&env, &holder, id);
        f.policies += 1;
        set_flight(&env, &f);
        CoverBought {
            flight,
            holder,
            policy: id,
            premium: f.terms.premium,
        }
        .publish(&env);
        id
    }

    // ----- oracle -----

    /// An attestor reports what happened to a flight. When a quorum agrees the
    /// flight becomes final. Returns the flight status after this report.
    pub fn attest(env: Env, attestor: Address, flight: Symbol, report: Report) -> FlightStatus {
        attestor.require_auth();
        let cfg = get_config(&env);
        if !cfg.attestors.contains(&attestor) {
            panic_with_error!(&env, Error::NotAnAttestor);
        }
        let mut f = load_flight(&env, &flight);
        if f.status != FlightStatus::Open {
            panic_with_error!(&env, Error::FlightNotOpen);
        }
        let now = env.ledger().timestamp();
        if now < f.terms.sales_close {
            panic_with_error!(&env, Error::BeforeSalesClose);
        }
        if let Report::Arrived(t) = report {
            if t > now {
                panic_with_error!(&env, Error::ArrivalInFuture);
            }
        }
        let mut reports = get_reports(&env, &flight);
        if reports.contains_key(attestor.clone()) {
            panic_with_error!(&env, Error::AlreadyAttested);
        }
        reports.set(attestor.clone(), report.clone());
        set_reports(&env, &flight, &reports);
        Attested {
            flight: flight.clone(),
            attestor,
            report,
        }
        .publish(&env);

        if let Some(status) = math::pick_consensus(&env, &reports, cfg.quorum, cfg.tolerance_secs)
        {
            f.status = status.clone();
            set_flight(&env, &f);
            FlightFinal { flight, status }.publish(&env);
        }
        f.status
    }

    /// If the attestors have not agreed by `scheduled_arrival + oracle_timeout`,
    /// anyone can void the flight so travelers get their premiums back.
    pub fn void_flight(env: Env, flight: Symbol) {
        let cfg = get_config(&env);
        let mut f = load_flight(&env, &flight);
        if f.status != FlightStatus::Open {
            panic_with_error!(&env, Error::FlightNotOpen);
        }
        if env.ledger().timestamp() < f.terms.scheduled_arrival + cfg.oracle_timeout_secs {
            panic_with_error!(&env, Error::TooEarlyToVoid);
        }
        f.status = FlightStatus::Void;
        set_flight(&env, &f);
        FlightFinal {
            flight,
            status: FlightStatus::Void,
        }
        .publish(&env);
    }

    // ----- settlement -----

    /// Settle one policy on a final flight. Anyone may call it; the money only
    /// ever goes to the policy holder. Returns the amount sent.
    pub fn settle(env: Env, policy: u64) -> i128 {
        let mut p = get_policy(&env, policy).unwrap_or_else(|| {
            panic_with_error!(&env, Error::PolicyNotFound);
        });
        if p.state != PolicyState::Active {
            panic_with_error!(&env, Error::PolicyNotActive);
        }
        let mut f = load_flight(&env, &p.flight);
        let amount = settle_inner(&env, &mut f, &mut p);
        set_flight(&env, &f);
        amount
    }

    /// Settle every live policy on a final flight in one call.
    /// Returns the total sent to travelers.
    pub fn settle_flight(env: Env, flight: Symbol) -> i128 {
        let mut f = load_flight(&env, &flight);
        if f.status == FlightStatus::Open {
            panic_with_error!(&env, Error::FlightNotFinal);
        }
        let mut total = 0i128;
        for id in get_flight_policies(&env, &flight).iter() {
            if let Some(mut p) = get_policy(&env, id) {
                if p.state == PolicyState::Active {
                    total += settle_inner(&env, &mut f, &mut p);
                }
            }
        }
        set_flight(&env, &f);
        total
    }

    // ----- views -----

    pub fn config(env: Env) -> Config {
        get_config(&env)
    }

    pub fn pool(env: Env) -> PoolState {
        get_pool(&env)
    }

    pub fn shares_of(env: Env, provider: Address) -> i128 {
        get_shares(&env, &provider)
    }

    pub fn flight(env: Env, flight: Symbol) -> Flight {
        load_flight(&env, &flight)
    }

    pub fn flights(env: Env) -> Vec<Symbol> {
        get_listed_flights(&env)
    }

    pub fn policy(env: Env, policy: u64) -> Policy {
        get_policy(&env, policy).unwrap_or_else(|| {
            panic_with_error!(&env, Error::PolicyNotFound);
        })
    }

    pub fn policies_of(env: Env, holder: Address) -> Vec<u64> {
        get_holder_policies(&env, &holder)
    }

    pub fn reports(env: Env, flight: Symbol) -> soroban_sdk::Map<Address, Report> {
        get_reports(&env, &flight)
    }

    /// What a policy on this flight would pay if it landed `minutes_late`
    /// minutes after schedule. Handy for the web app's live meter.
    pub fn quote(env: Env, flight: Symbol, minutes_late: u64) -> i128 {
        let f = load_flight(&env, &flight);
        math::payout_for(&f.terms, minutes_late)
    }
}

fn validate_config(env: &Env, cfg: &Config) {
    let n = cfg.attestors.len();
    // A quorum must be a strict majority so two different outcomes cannot both
    // reach it, and there must be at least one attestor.
    if n == 0 || cfg.quorum == 0 || cfg.quorum > n || cfg.quorum * 2 <= n {
        panic_with_error!(env, Error::InvalidConfig);
    }
    // No duplicate attestors.
    for i in 0..n {
        for j in (i + 1)..n {
            if cfg.attestors.get_unchecked(i) == cfg.attestors.get_unchecked(j) {
                panic_with_error!(env, Error::InvalidConfig);
            }
        }
    }
    if cfg.oracle_timeout_secs == 0 {
        panic_with_error!(env, Error::InvalidConfig);
    }
}

fn load_flight(env: &Env, flight: &Symbol) -> Flight {
    get_flight(env, flight).unwrap_or_else(|| panic_with_error!(env, Error::FlightNotFound))
}

/// Pay or refund one active policy on a final flight. Updates the pool and the
/// policy; the caller saves the flight.
fn settle_inner(env: &Env, f: &mut Flight, p: &mut Policy) -> i128 {
    let cfg = get_config(env);
    let mut pool = get_pool(env);
    let (amount, minutes_late, refund) = match f.status {
        FlightStatus::Open => panic_with_error!(env, Error::FlightNotFinal),
        FlightStatus::Landed(actual) => {
            let late = math::minutes_late(f.terms.scheduled_arrival, actual);
            (math::payout_for(&p.terms, late), late, false)
        }
        FlightStatus::Cancelled => (p.terms.cap, 0, false),
        FlightStatus::Void => (p.terms.premium, 0, true),
    };
    pool.reserved -= p.terms.cap;
    pool.assets -= amount;
    set_pool(env, &pool);
    p.state = if refund {
        PolicyState::Refunded
    } else {
        PolicyState::Paid(amount)
    };
    set_policy(env, p);
    f.settled += 1;
    if amount > 0 {
        token::TokenClient::new(env, &cfg.token).transfer(
            &env.current_contract_address(),
            &p.holder,
            &amount,
        );
    }
    if refund {
        PolicyRefunded {
            flight: p.flight.clone(),
            holder: p.holder.clone(),
            policy: p.id,
            amount,
        }
        .publish(env);
    } else {
        PolicyPaid {
            flight: p.flight.clone(),
            holder: p.holder.clone(),
            policy: p.id,
            amount,
            minutes_late,
        }
        .publish(env);
    }
    amount
}
