//! FlyingFish's own nftables-over-netlink library (own-nftables-lib epic).
//!
//! Purpose-built replacement for the `rustables` dependency, which could not express the
//! TCP MSS clamp (`exthdr` + `rt`) the Pi-router needs. Written from scratch over raw
//! netlink so every expression FlyingFish uses — including the ones rustables lacks — is
//! under our control and extensible.
//!
//! Milestones: M1 framing (`netlink`) · M2 socket + ACK (`socket`) · M3 chains + the
//! expression set for `apply_router` parity · M4 `exthdr`/`rt` MSS clamp · M5 napi wrapper
//! + rtnetlink routes, replacing the `netfilternft` addon.

pub mod netlink;
pub mod nft;
pub mod pmtu;
pub mod radv;
pub mod router;
pub mod socket;

/// The napi addon surface (gated behind the `napi` feature; see `napi_api`).
#[cfg(feature = "napi")]
mod napi_api;
