use soroban_sdk::{Address, Env, Map, Vec};

use crate::{FlightStatus, FlightTerms, Report};

/// Whole minutes between the scheduled and the actual arrival (0 if early).
pub fn minutes_late(scheduled: u64, actual: u64) -> u64 {
    if actual > scheduled {
        (actual - scheduled) / 60
    } else {
        0
    }
}

/// Payout for a policy whose flight landed `late` minutes after schedule:
/// nothing inside the grace period, then `rate_per_min` per full minute, up
/// to the cap.
pub fn payout_for(terms: &FlightTerms, late: u64) -> i128 {
    let grace = terms.grace_mins as u64;
    if late <= grace {
        return 0;
    }
    let billable = (late - grace) as i128;
    let raw = billable.saturating_mul(terms.rate_per_min);
    if raw > terms.cap {
        terms.cap
    } else {
        raw
    }
}

/// Shares minted for a deposit. The +1 offsets keep the first deposit 1:1 and
/// avoid dividing by zero if payouts ever drain the pool.
pub fn shares_for_deposit(amount: i128, assets: i128, total_shares: i128) -> i128 {
    if total_shares == 0 {
        return amount;
    }
    let assets = if assets < 0 { 0 } else { assets };
    amount * (total_shares + 1) / (assets + 1)
}

/// Tokens returned for burning `shares` (rounded down, so never more than the pool holds).
pub fn assets_for_shares(shares: i128, assets: i128, total_shares: i128) -> i128 {
    if total_shares == 0 || assets <= 0 {
        return 0;
    }
    shares * assets / total_shares
}

/// Decide a flight from attestor reports.
///
/// * `quorum` cancellations => Cancelled.
/// * Otherwise, the largest group of arrival reports that fit inside
///   `tolerance` seconds wins if it has at least `quorum` members; the flight
///   landed at that group's median.
/// * Otherwise there is no decision yet.
///
/// The config makes `quorum` a strict majority, so two outcomes can never
/// both qualify.
pub fn pick_consensus(
    env: &Env,
    reports: &Map<Address, Report>,
    quorum: u32,
    tolerance: u64,
) -> Option<FlightStatus> {
    let mut cancelled = 0u32;
    let mut times: Vec<u64> = Vec::new(env);
    for (_, r) in reports.iter() {
        match r {
            Report::Cancelled => cancelled += 1,
            Report::Arrived(t) => insert_sorted(&mut times, t),
        }
    }
    if cancelled >= quorum {
        return Some(FlightStatus::Cancelled);
    }
    let n = times.len();
    if n < quorum {
        return None;
    }
    // Sliding window over sorted times: find the widest cluster within tolerance.
    let mut best_start = 0u32;
    let mut best_len = 0u32;
    let mut j = 0u32;
    for i in 0..n {
        if j < i {
            j = i;
        }
        while j + 1 < n && times.get_unchecked(j + 1) - times.get_unchecked(i) <= tolerance {
            j += 1;
        }
        let len = j - i + 1;
        if len > best_len {
            best_len = len;
            best_start = i;
        }
    }
    if best_len < quorum {
        return None;
    }
    let mid = best_start + best_len / 2;
    let median = if best_len % 2 == 1 {
        times.get_unchecked(mid)
    } else {
        let a = times.get_unchecked(mid - 1);
        let b = times.get_unchecked(mid);
        a + (b - a) / 2
    };
    Some(FlightStatus::Landed(median))
}

fn insert_sorted(v: &mut Vec<u64>, t: u64) {
    let mut idx = v.len();
    for k in 0..v.len() {
        if t < v.get_unchecked(k) {
            idx = k;
            break;
        }
    }
    v.insert(idx, t);
}
