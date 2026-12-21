#![no_std]
//! Test-dollar faucet for the LateFee demo.
//!
//! The faucet is the admin of a Stellar Asset Contract ("tUSDC" on testnet), so
//! anyone can get demo money without a server holding an issuer key: one claim
//! per address per day.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token, Address, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    TooSoon = 1,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Token,
    Amount,
    Cooldown,
    Last(Address),
}

#[contract]
pub struct Faucet;

#[contractimpl]
impl Faucet {
    pub fn __constructor(env: Env, token: Address, amount: i128, cooldown_secs: u64) {
        let s = env.storage().instance();
        s.set(&Key::Token, &token);
        s.set(&Key::Amount, &amount);
        s.set(&Key::Cooldown, &cooldown_secs);
    }

    /// Mint the daily amount to `to`. Returns the amount minted.
    pub fn claim(env: Env, to: Address) -> i128 {
        to.require_auth();
        let s = env.storage().instance();
        s.extend_ttl(120_960, 518_400);
        let token: Address = s.get(&Key::Token).unwrap();
        let amount: i128 = s.get(&Key::Amount).unwrap();
        let cooldown: u64 = s.get(&Key::Cooldown).unwrap();
        let now = env.ledger().timestamp();
        let key = Key::Last(to.clone());
        let p = env.storage().persistent();
        if let Some(last) = p.get::<Key, u64>(&key) {
            if now < last + cooldown {
                panic_with_error!(&env, Error::TooSoon);
            }
        }
        p.set(&key, &now);
        p.extend_ttl(&key, 17_280, 34_560);
        token::StellarAssetClient::new(&env, &token).mint(&to, &amount);
        amount
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&Key::Token).unwrap()
    }

    pub fn amount(env: Env) -> i128 {
        env.storage().instance().get(&Key::Amount).unwrap()
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::{StellarAssetClient, TokenClient},
    };

    #[test]
    fn claim_once_a_day() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000);
        let issuer = Address::generate(&env);
        let sac = env.register_stellar_asset_contract_v2(issuer);
        let id = env.register(Faucet, (sac.address(), 100i128, 86_400u64));
        StellarAssetClient::new(&env, &sac.address()).set_admin(&id);
        let f = FaucetClient::new(&env, &id);
        let user = Address::generate(&env);
        assert_eq!(f.claim(&user), 100);
        assert_eq!(TokenClient::new(&env, &sac.address()).balance(&user), 100);
        assert!(f.try_claim(&user).is_err());
        env.ledger().set_timestamp(1_000 + 86_400);
        assert_eq!(f.claim(&user), 100);
    }
}
