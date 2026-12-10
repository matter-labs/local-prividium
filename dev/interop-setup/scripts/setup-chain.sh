#!/usr/bin/env bash
#
# Chain-side setup: funds the wallets and deploys the demo tokens, or reuses the ones in .env.tokens. Idempotent.
#
# Chain registration is deliberately NOT here — `reth-register-chains` in the deps compose does it
# at bring-up, waiting for the batches to reach the L1 message root and for the priority tx to be
# processed.

set -euo pipefail

L1_RPC=${L1_RPC:-http://127.0.0.1:5010}
A_RPC=${A_RPC:-http://127.0.0.1:3050}
B_RPC=${B_RPC:-http://127.0.0.1:3051}
A_CHAIN=${A_CHAIN:-6565}
B_CHAIN=${B_CHAIN:-6566}

# preset rich account, funded on both L2s. Usable as a funder ONLY while the policy service is off:
# it is not a linked Prividium wallet, so admit rejects its transactions with `user.not_found` before
# the native-transfer allowance is ever reached.
RICH_KEY=0x7726827caac94a7f9e1b160f7ea819f172f7b6f9d2a97f992c38edeab82d4110
# Per-chain funders: the local party, who IS a linked user there. A transfer to an EOA is allowed
# without a permission row (`transfer.native.allow`), but only once the sender resolves to a user.
ALICE_KEY=${ALICE_KEY:-0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a}
BOB_KEY=${BOB_KEY:-0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d}
# Seeded crypto-native users: Alice is the seed's "Test User", NOT the admin wallet — anvil #0 is
# already the interop and faucet operator, and sharing it makes user and operator activity
# indistinguishable on-chain.
ALICE=${ALICE:-0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC}
BOB=${BOB:-0x70997970C51812dc3A010C7d01b50e0d17dc79C8}
# Each instance's worker pays gas for executeAtomicBundle out of INTEROP_OPERATOR_PRIVATE_KEY
# (docker-compose-dual.yaml). It must be funded on the chain that instance drives — on BOTH, since
# each side executes its own incoming leg. An unfunded operator does not fail the flow loudly: that
# instance just retries forever while the other side completes, so one party pays and never gets paid.
OPERATOR=${OPERATOR:-0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266}
step() { printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
ok() { printf '    \033[0;32m%s\033[0m\n' "$1"; }

wait_for() { # wait_for <description> <command...>
    local what=$1; shift
    for _ in $(seq 1 120); do
        if "$@" >/dev/null 2>&1; then ok "$what ready"; return 0; fi
        sleep 2
    done
    echo "timed out waiting for $what" >&2; exit 1
}

step "Waiting for chains"
wait_for "L1 $L1_RPC" cast chain-id --rpc-url "$L1_RPC"
wait_for "chain $A_CHAIN" cast chain-id --rpc-url "$A_RPC"
wait_for "chain $B_CHAIN" cast chain-id --rpc-url "$B_RPC"

step "Funding wallets"
fund() { # fund <rpc> <address> <label> <funder key>
    local bal
    bal=$(cast balance "$2" --rpc-url "$1")
    # Compare by digit count, not arithmetic: 10 ETH is 1e19 wei, past bash's 64-bit range.
    # Fewer than 19 digits means below 1 ETH, which is plenty of headroom for gas here.
    if [ "${#bal}" -lt 19 ]; then
        cast send --private-key "$4" --rpc-url "$1" "$2" --value 10ether >/dev/null
        ok "$3 funded with 10 ETH"
    else
        ok "$3 already funded ($(cast from-wei "$bal") ETH)"
    fi
}
# Alice and Bob come pre-funded from the preset; the rich account is only needed if they somehow are
# not, which is also the one case where the policy service would reject the transfer.
fund "$A_RPC" "$ALICE" "Alice on $A_CHAIN" "$RICH_KEY"
fund "$B_RPC" "$BOB" "Bob on $B_CHAIN" "$RICH_KEY"
fund "$A_RPC" "$OPERATOR" "interop operator on $A_CHAIN" "$ALICE_KEY"
fund "$B_RPC" "$OPERATOR" "interop operator on $B_CHAIN" "$BOB_KEY"

step "Deploying or reusing tokens"
# Resolve against this script's own directory: `pnpm run` executes from the package root, not here.
DEPLOY_OUT=$(tsx "$(dirname "${BASH_SOURCE[0]}")/deploy-tokens.ts")
echo "$DEPLOY_OUT" | grep -E '^TOKEN_[AB]:' || true
TOKEN_A=$(echo "$DEPLOY_OUT" | grep -oE 'TOKEN_A=0x[0-9a-fA-F]{40}' | head -1 | cut -d= -f2)
TOKEN_B=$(echo "$DEPLOY_OUT" | grep -oE 'TOKEN_B=0x[0-9a-fA-F]{40}' | head -1 | cut -d= -f2)
[ -n "$TOKEN_A" ] && [ -n "$TOKEN_B" ] || { echo "could not parse token addresses" >&2; exit 1; }

step "Ready"
ok "TOKEN_A=$TOKEN_A TOKEN_B=$TOKEN_B, saved in .env.tokens for the other scripts"
