//! M4 verification: build the native MSS clamp with our own lib and confirm the kernel
//! renders it as `tcp flags syn tcp option maxseg size set rt mtu`.
//!
//!   cargo build --example mss
//!   unshare -rn bash -c './target/debug/examples/mss && nft list ruleset'

use flyingfish_netfilter::netlink::{Batch, NFPROTO_INET};
use flyingfish_netfilter::nft::{
    add_chain, add_rule, BaseChain, Rule, NF_ACCEPT, NF_INET_FORWARD, NF_IP_PRI_MANGLE,
};
use flyingfish_netfilter::socket;

fn main() {
    let mut b = Batch::new();
    b.table(true, NFPROTO_INET, "ff-mss");
    add_chain(
        &mut b,
        NFPROTO_INET,
        "ff-mss",
        "clamp",
        Some(BaseChain {
            hooknum: NF_INET_FORWARD,
            priority: NF_IP_PRI_MANGLE,
            policy: NF_ACCEPT,
            chain_type: "filter",
        }),
    );

    let mut r = Rule::new();
    r.mss_clamp();
    add_rule(&mut b, NFPROTO_INET, "ff-mss", "clamp", &r);

    let bytes = b.finish();
    match socket::apply(&bytes) {
        Ok(()) => println!("OK: kernel accepted the MSS-clamp batch"),
        Err(e) => {
            eprintln!("FAIL: kernel rejected the batch: {e}");
            std::process::exit(1);
        }
    }
}
