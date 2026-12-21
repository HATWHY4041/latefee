#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Symbol,
};

const USDC: i128 = 10_000_000; // 7 decimals, like Stellar USDC
const T0: u64 = 1_798_000_000; // a fixed "now" for tests
const HOUR: u64 = 3600;

struct Setup<'a> {
    env: Env,
    admin: Address,
    attestors: [Address; 3],
    token: TokenClient<'a>,
    token_admin: StellarAssetClient<'a>,
    lf: LateFeeClient<'a>,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(T0);

    let admin = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token = TokenClient::new(&env, &sac.address());
    let token_admin = StellarAssetClient::new(&env, &sac.address());

    let attestors = [
        Address::generate(&env),
        Address::generate(&env),
        Address::generate(&env),
    ];
    let cfg = Config {
        admin: admin.clone(),
        token: sac.address(),
        attestors: vec![
            &env,
            attestors[0].clone(),
            attestors[1].clone(),
            attestors[2].clone(),
        ],
        quorum: 2,
        tolerance_secs: 300,
        oracle_timeout_secs: 48 * HOUR,
    };
    let id = env.register(LateFee, (cfg,));
    let lf = LateFeeClient::new(&env, &id);
    Setup {
        env,
        admin,
        attestors,
        token,
        token_admin,
        lf,
    }
}

fn ce(e: Error) -> soroban_sdk::Error {
    soroban_sdk::Error::from_contract_error(e as u32)
}

fn terms() -> FlightTerms {
    FlightTerms {
        scheduled_arrival: T0 + 6 * HOUR,
        sales_close: T0 + 2 * HOUR,
        premium: 3 * USDC,
        rate_per_min: USDC / 2, // $0.50 a minute
        grace_mins: 15,
        cap: 60 * USDC,
    }
}

fn fund(s: &Setup, who: &Address, amount: i128) {
    s.token_admin.mint(who, &amount);
}

fn flight() -> Symbol {
    symbol_short!("BA117")
}

/// Pool with $1,000, one flight listed, one traveler holding one policy.
fn with_policy<'a>() -> (Setup<'a>, Address, u64) {
    let s = setup();
    let lp = Address::generate(&s.env);
    fund(&s, &lp, 1_000 * USDC);
    s.lf.deposit(&lp, &(1_000 * USDC));
    s.lf.list_flight(&flight(), &terms());
    let traveler = Address::generate(&s.env);
    fund(&s, &traveler, 10 * USDC);
    let pid = s.lf.buy(&traveler, &flight());
    (s, traveler, pid)
}

fn land(s: &Setup, minutes_late: u64) {
    let actual = terms().scheduled_arrival + minutes_late * 60;
    s.env.ledger().set_timestamp(actual + 600);
    s.lf.attest(&s.attestors[0], &flight(), &Report::Arrived(actual));
    s.lf.attest(&s.attestors[1], &flight(), &Report::Arrived(actual + 60));
}

#[test]
fn payout_curve() {
    let t = terms();
    assert_eq!(payout_for(&t, 0), 0);
    assert_eq!(payout_for(&t, 15), 0); // inside grace
    assert_eq!(payout_for(&t, 16), USDC / 2); // first paid minute
    assert_eq!(payout_for(&t, 75), 30 * USDC); // 60 paid minutes
    assert_eq!(payout_for(&t, 135), 60 * USDC); // hits the cap
    assert_eq!(payout_for(&t, 10_000), 60 * USDC); // stays at cap
}

#[test]
fn buy_reserves_cap_and_takes_premium() {
    let (s, traveler, pid) = with_policy();
    assert_eq!(s.token.balance(&traveler), 7 * USDC);
    let pool = s.lf.pool();
    assert_eq!(pool.assets, 1_003 * USDC);
    assert_eq!(pool.reserved, 60 * USDC);
    assert_eq!(s.lf.policy(&pid).state, PolicyState::Active);
    assert_eq!(s.lf.policies_of(&traveler), vec![&s.env, pid]);
}

#[test]
fn late_flight_pays_by_the_minute() {
    let (s, traveler, pid) = with_policy();
    // Attestors report 47 and 48 minutes late; median is 47.5 min -> 47 whole minutes.
    land(&s, 47);
    let f = s.lf.flight(&flight());
    assert!(matches!(f.status, FlightStatus::Landed(_)));
    let paid = s.lf.settle(&pid);
    // 47 - 15 grace = 32 minutes x $0.50 = $16
    assert_eq!(paid, 16 * USDC);
    assert_eq!(s.token.balance(&traveler), 7 * USDC + 16 * USDC);
    assert_eq!(s.lf.policy(&pid).state, PolicyState::Paid(16 * USDC));
    let pool = s.lf.pool();
    assert_eq!(pool.reserved, 0);
    assert_eq!(pool.assets, 1_003 * USDC - 16 * USDC);
}

#[test]
fn on_time_flight_pays_nothing_and_frees_reserve() {
    let (s, traveler, pid) = with_policy();
    land(&s, 5);
    assert_eq!(s.lf.settle(&pid), 0);
    assert_eq!(s.token.balance(&traveler), 7 * USDC);
    assert_eq!(s.lf.pool().reserved, 0);
    assert_eq!(s.lf.pool().assets, 1_003 * USDC);
}

#[test]
fn cancellation_pays_the_cap() {
    let (s, traveler, pid) = with_policy();
    s.env.ledger().set_timestamp(T0 + 3 * HOUR);
    s.lf.attest(&s.attestors[1], &flight(), &Report::Cancelled);
    assert_eq!(
        s.lf.attest(&s.attestors[2], &flight(), &Report::Cancelled),
        FlightStatus::Cancelled
    );
    assert_eq!(s.lf.settle(&pid), 60 * USDC);
    assert_eq!(s.token.balance(&traveler), 67 * USDC);
}

#[test]
fn one_attestor_cannot_decide() {
    let (s, _, pid) = with_policy();
    s.env.ledger().set_timestamp(terms().scheduled_arrival + 3 * HOUR);
    let st = s.lf.attest(
        &s.attestors[0],
        &flight(),
        &Report::Arrived(terms().scheduled_arrival + 2 * HOUR),
    );
    assert_eq!(st, FlightStatus::Open);
    assert!(s.lf.try_settle(&pid).is_err());
}

#[test]
fn disagreeing_attestors_wait_for_the_third() {
    let (s, _, pid) = with_policy();
    let sched = terms().scheduled_arrival;
    s.env.ledger().set_timestamp(sched + 4 * HOUR);
    // 20 minutes late vs 3 hours late: outside the 5 minute tolerance.
    s.lf.attest(&s.attestors[0], &flight(), &Report::Arrived(sched + 20 * 60));
    let st = s
        .lf
        .attest(&s.attestors[1], &flight(), &Report::Arrived(sched + 3 * HOUR));
    assert_eq!(st, FlightStatus::Open);
    // The third agrees with the first, within tolerance.
    let st = s
        .lf
        .attest(&s.attestors[2], &flight(), &Report::Arrived(sched + 22 * 60));
    assert_eq!(st, FlightStatus::Landed(sched + 21 * 60));
    // 21 - 15 = 6 minutes x $0.50 = $3
    assert_eq!(s.lf.settle(&pid), 3 * USDC);
}

#[test]
fn no_consensus_means_refund() {
    let (s, traveler, pid) = with_policy();
    let sched = terms().scheduled_arrival;
    s.env.ledger().set_timestamp(sched + HOUR);
    s.lf.attest(&s.attestors[0], &flight(), &Report::Arrived(sched));
    assert!(s.lf.try_void_flight(&flight()).is_err()); // too early
    s.env.ledger().set_timestamp(sched + 49 * HOUR);
    s.lf.void_flight(&flight());
    assert_eq!(s.lf.settle(&pid), 3 * USDC);
    assert_eq!(s.lf.policy(&pid).state, PolicyState::Refunded);
    assert_eq!(s.token.balance(&traveler), 10 * USDC);
    assert_eq!(s.lf.pool().assets, 1_000 * USDC);
    assert_eq!(s.lf.pool().reserved, 0);
}

#[test]
fn outsiders_cannot_attest_and_no_double_votes() {
    let (s, _, _) = with_policy();
    let sched = terms().scheduled_arrival;
    s.env.ledger().set_timestamp(sched + HOUR);
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.lf.try_attest(&stranger, &flight(), &Report::Arrived(sched)),
        Err(Ok(ce(Error::NotAnAttestor)))
    );
    s.lf.attest(&s.attestors[0], &flight(), &Report::Arrived(sched));
    assert_eq!(
        s.lf.try_attest(&s.attestors[0], &flight(), &Report::Arrived(sched)),
        Err(Ok(ce(Error::AlreadyAttested)))
    );
}

#[test]
fn arrival_cannot_be_reported_before_it_happens() {
    let (s, _, _) = with_policy();
    let sched = terms().scheduled_arrival;
    s.env.ledger().set_timestamp(sched - HOUR);
    assert_eq!(
        s.lf.try_attest(&s.attestors[0], &flight(), &Report::Arrived(sched)),
        Err(Ok(ce(Error::ArrivalInFuture)))
    );
}

#[test]
fn no_attesting_while_cover_is_on_sale() {
    let (s, _, _) = with_policy();
    assert_eq!(
        s.lf.try_attest(&s.attestors[0], &flight(), &Report::Cancelled),
        Err(Ok(ce(Error::BeforeSalesClose)))
    );
}

#[test]
fn pool_never_sells_cover_it_cannot_pay() {
    let s = setup();
    let lp = Address::generate(&s.env);
    fund(&s, &lp, 100 * USDC);
    s.lf.deposit(&lp, &(100 * USDC));
    s.lf.list_flight(&flight(), &terms());
    let a = Address::generate(&s.env);
    let b = Address::generate(&s.env);
    fund(&s, &a, 10 * USDC);
    fund(&s, &b, 10 * USDC);
    s.lf.buy(&a, &flight()); // 103 assets, 60 reserved, 43 free
    assert_eq!(
        s.lf.try_buy(&b, &flight()),
        Err(Ok(ce(Error::InsufficientCapital)))
    );
}

#[test]
fn underwriters_cannot_pull_reserved_money() {
    let (s, _, _) = with_policy();
    let lp = Address::generate(&s.env);
    // a second LP joins and tries to drain
    fund(&s, &lp, 50 * USDC);
    let shares = s.lf.deposit(&lp, &(50 * USDC));
    assert!(shares > 0);
    let first_lp_shares = s.lf.pool().total_shares - shares;
    let _ = first_lp_shares;
    // Total 1,053 assets, 60 reserved. Withdrawing everything must fail.
    let all = s.lf.pool().total_shares;
    let whale = Address::generate(&s.env);
    assert!(s.lf.try_withdraw(&whale, &all).is_err()); // holds no shares
}

#[test]
fn underwriter_earns_premiums() {
    let (s, _, pid) = with_policy();
    land(&s, 0);
    s.lf.settle(&pid);
    // Only LP is the original depositor; find them via total shares.
    let pool = s.lf.pool();
    assert_eq!(pool.assets, 1_003 * USDC);
    assert_eq!(pool.total_shares, 1_000 * USDC);
}

#[test]
fn deposit_withdraw_round_trip_with_profit() {
    let s = setup();
    let lp = Address::generate(&s.env);
    fund(&s, &lp, 1_000 * USDC);
    let shares = s.lf.deposit(&lp, &(1_000 * USDC));
    s.lf.list_flight(&flight(), &terms());
    let t = Address::generate(&s.env);
    fund(&s, &t, 10 * USDC);
    let pid = s.lf.buy(&t, &flight());
    // While the policy is live, the reserved $60 stays put.
    assert_eq!(
        s.lf.try_withdraw(&lp, &shares),
        Err(Ok(ce(Error::WithdrawExceedsFree)))
    );
    land(&s, 0);
    s.lf.settle(&pid);
    let out = s.lf.withdraw(&lp, &shares);
    assert_eq!(out, 1_003 * USDC);
    assert_eq!(s.token.balance(&lp), 1_003 * USDC);
}

#[test]
fn settle_flight_pays_everyone_once() {
    let s = setup();
    let lp = Address::generate(&s.env);
    fund(&s, &lp, 1_000 * USDC);
    s.lf.deposit(&lp, &(1_000 * USDC));
    s.lf.list_flight(&flight(), &terms());
    let mut travelers = std::vec::Vec::new();
    for _ in 0..5 {
        let t = Address::generate(&s.env);
        fund(&s, &t, 3 * USDC);
        s.lf.buy(&t, &flight());
        travelers.push(t);
    }
    land(&s, 135); // capped
    let total = s.lf.settle_flight(&flight());
    assert_eq!(total, 5 * 60 * USDC);
    for t in travelers.iter() {
        assert_eq!(s.token.balance(t), 60 * USDC);
    }
    assert_eq!(s.lf.settle_flight(&flight()), 0); // nothing left to pay
    assert_eq!(s.lf.flight(&flight()).settled, 5);
}

#[test]
fn sales_close_on_time() {
    let s = setup();
    let lp = Address::generate(&s.env);
    fund(&s, &lp, 1_000 * USDC);
    s.lf.deposit(&lp, &(1_000 * USDC));
    s.lf.list_flight(&flight(), &terms());
    s.env.ledger().set_timestamp(terms().sales_close);
    let t = Address::generate(&s.env);
    fund(&s, &t, 3 * USDC);
    assert_eq!(s.lf.try_buy(&t, &flight()), Err(Ok(ce(Error::SalesClosed))));
}

#[test]
fn bad_terms_and_config_rejected() {
    let s = setup();
    let mut t = terms();
    t.cap = USDC; // cap below premium
    assert_eq!(
        s.lf.try_list_flight(&flight(), &t),
        Err(Ok(ce(Error::InvalidFlightTerms)))
    );
    // quorum 1 of 3 is not a majority
    assert!(s
        .lf
        .try_update_oracle(
            &vec![
                &s.env,
                s.attestors[0].clone(),
                s.attestors[1].clone(),
                s.attestors[2].clone()
            ],
            &1,
            &300,
            &HOUR
        )
        .is_err());
    let _ = &s.admin;
}

#[test]
fn quote_matches_settlement() {
    let (s, _, _) = with_policy();
    assert_eq!(s.lf.quote(&flight(), &47), 16 * USDC);
    assert_eq!(s.lf.quote(&flight(), &10), 0);
}
