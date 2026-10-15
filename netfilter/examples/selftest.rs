//! M2 kernel-acceptance selftest: build a batch that creates a throwaway table and confirm
//! the kernel ACKs it. Run it in a rootless, isolated network namespace so it never touches
//! a real ruleset:
//!
//!   unshare -rn bash -c 'cargo run -q --example selftest && nft list tables'
//!
//! Expected: "OK: kernel accepted the batch" followed by `table inet flyingfish-selftest`.

use flyingfish_netfilter::netlink::{Batch, NFPROTO_INET};
use flyingfish_netfilter::socket;

fn main() {
    let mut batch = Batch::new();
    batch.table(true, NFPROTO_INET, "flyingfish-selftest");
    let bytes = batch.finish();

    match socket::apply(&bytes) {
        Ok(()) => println!("OK: kernel accepted the batch (table inet flyingfish-selftest created)"),
        Err(e) => {
            eprintln!("FAIL: kernel rejected the batch: {e}");
            std::process::exit(1);
        }
    }
}
