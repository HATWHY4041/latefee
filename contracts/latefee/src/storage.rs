use soroban_sdk::{contracttype, Address, Env, Map, Symbol, Vec};

use crate::{Config, Flight, Policy, PoolState, Report};

/// Keep entries alive about 30 days (5 s ledgers) and top up when under ~7 days.
const TTL_THRESHOLD: u32 = 120_960;
const TTL_EXTEND: u32 = 518_400;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config,
    Pool,
    NextPolicy,
    Flights,
    Shares(Address),
    Flight(Symbol),
    FlightPolicies(Symbol),
    Reports(Symbol),
    Policy(u64),
    HolderPolicies(Address),
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

fn get_p<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey) -> Option<V> {
    let v = env.storage().persistent().get::<DataKey, V>(key);
    if v.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
    }
    v
}

fn set_p<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, v: &V) {
    env.storage().persistent().set(key, v);
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}

pub fn set_config(env: &Env, cfg: &Config) {
    env.storage().instance().set(&DataKey::Config, cfg);
    bump_instance(env);
}

pub fn get_config(env: &Env) -> Config {
    bump_instance(env);
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .unwrap_or_else(|| soroban_sdk::panic_with_error!(env, crate::Error::NotInitialized))
}

pub fn set_pool(env: &Env, pool: &PoolState) {
    env.storage().instance().set(&DataKey::Pool, pool);
}

pub fn get_pool(env: &Env) -> PoolState {
    env.storage().instance().get(&DataKey::Pool).unwrap()
}

pub fn next_policy_id(env: &Env) -> u64 {
    let id: u64 = env
        .storage()
        .instance()
        .get(&DataKey::NextPolicy)
        .unwrap_or(1);
    env.storage().instance().set(&DataKey::NextPolicy, &(id + 1));
    id
}

pub fn get_shares(env: &Env, who: &Address) -> i128 {
    get_p(env, &DataKey::Shares(who.clone())).unwrap_or(0)
}

pub fn set_shares(env: &Env, who: &Address, shares: i128) {
    set_p(env, &DataKey::Shares(who.clone()), &shares);
}

pub fn has_flight(env: &Env, id: &Symbol) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Flight(id.clone()))
}

pub fn get_flight(env: &Env, id: &Symbol) -> Option<Flight> {
    get_p(env, &DataKey::Flight(id.clone()))
}

pub fn set_flight(env: &Env, f: &Flight) {
    set_p(env, &DataKey::Flight(f.id.clone()), f);
}

pub fn get_listed_flights(env: &Env) -> Vec<Symbol> {
    get_p(env, &DataKey::Flights).unwrap_or(Vec::new(env))
}

pub fn add_listed_flight(env: &Env, id: &Symbol) {
    let mut all = get_listed_flights(env);
    all.push_back(id.clone());
    set_p(env, &DataKey::Flights, &all);
}

pub fn get_flight_policies(env: &Env, id: &Symbol) -> Vec<u64> {
    get_p(env, &DataKey::FlightPolicies(id.clone())).unwrap_or(Vec::new(env))
}

pub fn set_flight_policies(env: &Env, id: &Symbol, ids: &Vec<u64>) {
    set_p(env, &DataKey::FlightPolicies(id.clone()), ids);
}

pub fn get_reports(env: &Env, id: &Symbol) -> Map<Address, Report> {
    get_p(env, &DataKey::Reports(id.clone())).unwrap_or(Map::new(env))
}

pub fn set_reports(env: &Env, id: &Symbol, r: &Map<Address, Report>) {
    set_p(env, &DataKey::Reports(id.clone()), r);
}

pub fn get_policy(env: &Env, id: u64) -> Option<Policy> {
    get_p(env, &DataKey::Policy(id))
}

pub fn set_policy(env: &Env, p: &Policy) {
    set_p(env, &DataKey::Policy(p.id), p);
}

pub fn get_holder_policies(env: &Env, who: &Address) -> Vec<u64> {
    get_p(env, &DataKey::HolderPolicies(who.clone())).unwrap_or(Vec::new(env))
}

pub fn add_holder_policy(env: &Env, who: &Address, id: u64) {
    let mut ids = get_holder_policies(env, who);
    ids.push_back(id);
    set_p(env, &DataKey::HolderPolicies(who.clone()), &ids);
}
