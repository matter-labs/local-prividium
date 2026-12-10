#!/usr/bin/env bash
# Registers the two L2s with each other on L1 so atomic interop can route between them. Idempotent.
# Usage: register-chains.sh <l1-rpc> <l2-rpc> <chain-a-id> <chain-b-id>
set -o errexit
set -o nounset
set -o pipefail

readonly L1_RPC=$1
readonly L2_RPC=$2
readonly CHAIN_A=$3 CHAIN_B=$4
# Anvil account #0, funded in the fixture genesis.
readonly SENDER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

main() {
    local -r bridgehub=$(cast rpc --rpc-url "${L2_RPC}" zks_getBridgehubContract | tr -d '"')
    local -r registration_sender=$(l1_call "${bridgehub}" 'chainRegistrationSender()(address)')
    local -r message_root=$(l1_call "${bridgehub}" 'messageRoot()(address)')

    register "${CHAIN_B}" "${CHAIN_A}"
    register "${CHAIN_A}" "${CHAIN_B}"
}

# Confirms on L1 only: with a policy service configured, the L2 refuses eth_call without a known `from`.
register() {
    local -r chain=$1 registered_on=$2
    local -r registered_on_diamond=$(l1_call "${bridgehub}" 'getZKChain(uint256)(address)' "${registered_on}")

    if [[ $(l1_call "${registration_sender}" 'chainRegisteredOnChain(uint256,uint256)(bool)' "${chain}" \
        "${registered_on}") == false ]]; then
        # The registration message is only accepted once the chain has a batch settled in the L1 message root.
        wait_for "chain ${chain} batches in the L1 message root" \
            "[[ \$(l1_call ${message_root} 'chainTreeLeafCount(uint256)(uint256)' ${chain}) != 0 ]]"
        cast send "${registration_sender}" 'registerChain(uint256,uint256)' "${chain}" "${registered_on}" \
            --private-key "${SENDER_KEY}" --gas-limit 500000 --rpc-url "${L1_RPC}" > /dev/null
    fi

    wait_for "chain ${registered_on} to execute the registration" \
        "[[ \$(l1_call ${registered_on_diamond} 'getFirstUnprocessedPriorityTx()(uint256)') == \
        \$(l1_call ${registered_on_diamond} 'getTotalPriorityTxs()(uint256)') ]]"
    echo "chain ${chain} registered on ${registered_on}"
}

l1_call() {
    cast call "$1" "$2" "${@:3}" --rpc-url "${L1_RPC}" | cut -d' ' -f1
}

wait_for() {
    local -r description=$1 condition=$2
    for _ in $(seq 1 150); do
        if eval "${condition}"; then
            return
        fi
        sleep 2
    done
    echo "timed out waiting for ${description}" >&2
    exit 1
}

main "$@"
