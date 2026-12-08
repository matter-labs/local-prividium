# Local Prividium™ Development Environment

A Docker Compose setup for running a complete Prividium™ cluster locally.

> [!CAUTION]
> This repository is for local development only.
> The stack uses localhost-only URLs, seeded test users, test wallets, fixed development keys, and local infrastructure such as Anvil and a local zkSync OS instance.
> Do not reuse these Docker Compose files, credentials, keys, or defaults against any shared or public network.

## Prerequisites

- Docker with Docker Compose 2.24 or later (Docker Desktop or Docker Engine).
- At least 4 GB of memory and 15 GB of free disk for Docker. The images take about 10 GB.
- These host ports free: `3000`, `3001`, `3002`, `3010`, `3100`, `5010`, `5050`, `5080`, `5432`, `8000`, `8080`, `8081`, `9090`, `9091`.
- Registry credentials for `quay.io`, provided by the Matter Labs team.

## Getting Started

> [!WARNING]
> Request access to our private docker registry before continuing with these instructions.

Run every command from the root of this repository.

### 1. Authenticate with Docker Registry

Authenticate with the information provided by the MatterLabs team:

```bash
DOCKER_USERNAME=matterlabs_enterprise+your_username
echo 'password_provided_by_matterlabs' | docker login quay.io -u "$DOCKER_USERNAME" --password-stdin
```

### 2. Start the Cluster

Start dependencies and core services:

```bash
docker compose up -d
```

The first start pulls all images and takes a few minutes.

### 3. Wait for the API

```bash
until curl -sf http://localhost:8000/health > /dev/null; do echo "Waiting for the Prividium API..."; sleep 5; done
```

The API runs its database migrations on startup. The next step needs them.

### 4. Seed Users and Services

```bash
cat dev/wallet-auth/seed-wallet-auth.sql dev/service-auth/seed-webhook-service.sql \
  | docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d prividium_api
```

This adds the wallet-based test users and the account the webhook service uses to read the chain. It is safe to run
again.

### 5. Access the Application

Open the User Panel at **http://localhost:3001**

Click **"Sign in with Keycloak"** and use one of the pre-configured test users:

| Email           | Password |
|-----------------|----------|
| admin@local.dev | password |
| user1@local.dev | password |
| user2@local.dev | password |

Alternatively, you can login via a MetaMask wallet by clicking **"Sign in with Wallet"**:

| Wallet Address                           | Private Key                                                        |
|------------------------------------------|--------------------------------------------------------------------|
| f39Fd6e51aad88F6F4ce6aB8827279cffFb92266 | 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 |
| 70997970C51812dc3A010C7d01b50e0d17dc79C8 | 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d |
| 3C44CdDdB6a900fa2b585dd299e03d12FA4293BC | 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a |

These wallet-based test users all have wallet addresses derived from the standard test mnemonic:

```
test test test test test test test test test test test junk
```

The first wallet (`f39F…2266`) is an admin.

### 6. Access Other Applications

Login to the Admin Panel at **http://localhost:3000**

Login to the Block Explorer at **http://localhost:3010** (Be sure a wallet is associated with the user's account)

---

## Architecture

### Core Services (`docker-compose.yaml`)

The main Prividium™ application services:

- **Admin Panel** - Administrative interface for managing Prividium™
- **User Panel** - User login for Prividium™
- **Prividium API** - API services, including control and permissions and protected rpc.

### Dependencies (`docker-compose-deps.yaml`)

Supporting infrastructure services:

- **PostgreSQL** - Database for prividium api and block explorer
- **Keycloak** - Identity provider for OIDC authentication
- **zkSync OS** - Layer 2 sequencer
- **L1 (Anvil)** - Local Ethereum execution layer used as the settlement layer for this sandbox
- **Block Explorer** - Transaction explorer
- **Webhook Service** - Delivers webhooks for on-chain activity
- **Prometheus** - Metrics collection
- **Grafana** - Metrics visualization

### What the Local Chain Publishes to L1

The local chain is configured like a live Prividium chain: a validium that publishes only L2→L1 logs to L1. Each batch
posts a commitment, a proof and a blob with those logs. Contract code, contract state and L2 transactions stay off L1.

Some data is public on L1 by design:

- Deposits and other L1→L2 transactions, including their calldata
- L2→L1 messages, such as withdrawals, once they are finalized on L1

To check the setting, read it from the chain's L1 contract. `1` means logs only. The commands run `cast` inside the
stack's L1:

```bash
DIAMOND=$(docker compose exec -T l1 cast call --rpc-url http://localhost:5010 0x24420e672f8711a040e8ab27ac33026d277a7e2d 'getZKChain(uint256)(address)' 506)
docker compose exec -T l1 cast call --rpc-url http://localhost:5010 "$DIAMOND" 'getPubdataContent()(uint8)'
```

With the Geth or Besu L1, run the same two `cast` commands on your machine, without `docker compose exec -T l1`. This needs [Foundry](https://getfoundry.sh).

`zksyncos` refuses to start if this value differs from `l1_sender.expected_pubdata_content` in
`dev/zksyncos/config.yaml`.

---

## Available URLs

### Application

| Service        | URL                   |
|----------------|-----------------------|
| User Panel     | http://localhost:3001 |
| Admin Panel    | http://localhost:3000 |
| Block Explorer | http://localhost:3010 |

### APIs

| Service            | URL                   |
|--------------------|-----------------------|
| Prividium API      | http://localhost:8000 |
| Block Explorer API | http://localhost:3002 |

### Blockchain

| Service        | URL                   |
|----------------|-----------------------|
| zkSync OS RPC  | http://localhost:5050 |
| L1 (Anvil) RPC | http://localhost:5010 |

### Infrastructure

| Service        | URL                   | Credentials         |
|----------------|-----------------------|---------------------|
| Keycloak Admin | http://localhost:5080 | admin / admin       |
| Grafana        | http://localhost:3100 | admin / admin       |
| Prometheus     | http://localhost:9090 | -                   |
| PostgreSQL     | localhost:5432        | postgres / postgres |

### Metrics

| Service               | URL                   |
|-----------------------|-----------------------|
| Prividium API Metrics | http://localhost:9091 |

---

## Requesting Additional Funds

As everything is running locally, there are rich accounts on the L2.

You can use the following to "add assets" directly to any other account for testing. It runs `cast` inside the stack's L1
container:

```bash
docker compose exec l1 cast send --rpc-url http://zksyncos:3050 <address-to-fund> --value 1ether \
  --private-key 0x7726827caac94a7f9e1b160f7ea819f172f7b6f9d2a97f992c38edeab82d4110
```

---

## Viewing Available Versions

To see which image versions are available (useful for updating `docker-compose.yaml`):

```bash
# Install skopeo if needed, then log in
skopeo login --username "$DOCKER_USERNAME" quay.io

# List available tags for a service
skopeo list-tags docker://quay.io/matterlabs_enterprise/prividium-user-panel
```

---

## Stopping the Cluster

```bash
# Stop services
docker compose down

# To remove all data volumes as well
docker compose down -v
```

After `down -v`, start again from [step 2](#2-start-the-cluster) and run the seed step again.

---

## Running for Longer Sessions

By default, the local L1 keeps under two hours of history. A stack that has run longer than that cannot restart
without a [reset](#reset). For longer sessions, run the stack with the Geth L1 instead. It keeps the full history, so you
can stop and restart the stack at any time.

This needs Docker Compose 2.24.4 or later.

Set the Compose files once in your terminal. Every `docker compose` command in this README then uses the Geth L1:

```bash
export COMPOSE_FILE=docker-compose.yaml:docker-compose-geth.yaml
```

Switch an existing stack with a reset, then start it:

```bash
docker compose down -v
docker compose up -d
```

Then wait for the API and seed again ([steps 3 and 4](#3-wait-for-the-api)). The first start also deploys the contracts
on the local L1, which adds about a minute.

Keep `COMPOSE_FILE` set while you use this stack. Add the `export` line to your shell profile, or run it again in each
new terminal. Running `docker compose up` without it switches the stack back to the default L1, which then needs a
reset.

The Geth L1 has no `cast`. To fund accounts, install [Foundry](https://getfoundry.sh) and run `cast` on your machine:

```bash
cast send --rpc-url http://localhost:5050 <address-to-fund> --value 1ether \
  --private-key 0x7726827caac94a7f9e1b160f7ea819f172f7b6f9d2a97f992c38edeab82d4110
```

---

## Two-Chain Atomic Interop (Optional)

Runs two Prividium instances on two chains that are registered with each other, with a demo app on each. A swap
between them either completes on both chains or is refunded on both.

This setup uses the same host ports as the single-chain cluster, so stop that first with `docker compose down`.

Define three shortcuts in your shell; every command below uses them:

```bash
deps() { docker compose -f docker-compose-deps-dual.yaml -f docker-compose-reth.yaml -f docker-compose-deps-dual-reth.yaml "$@"; }
apps() { docker compose -f docker-compose-dual.yaml -f docker-compose-dual-reth.yaml "$@"; }
setup() { apps run --rm interop-setup "$@"; }
```

### 1. Start the Chains

```bash
deps up -d --wait
```

This starts a Reth L1 and two L2 chains (`6565` and `6566`) and registers the chains with each other. The first start
takes a few minutes.

### 2. Start the Instances and Set Up Interop

```bash
apps up --attach interop-bootstrap
```

This starts both Prividium instances, then runs the interop setup and shows its progress step by step:

- loads the demo users and links them to Keycloak
- connects the two instances
- funds the wallets
- deploys two demo tokens and gives them to Alice and Bob
- grants the permissions the swaps need
- registers the demo apps for sign-in
- runs a first swap

The first run takes a few minutes, most of it the first swap waiting for the L1 to finalize. The command returns when
the setup has finished. The demo apps start right away and pick up the setup's settings as it writes them; use them
once the setup is done.

The setup runs again on every `up` and skips each finished step, so a restart takes seconds. If a step fails, the setup
stops and shows the error (marked `✗`): fix the cause and run the same command again. `apps up -d` runs the same setup
in the background; `apps logs -f interop-bootstrap` shows its output.

### 3. Run a Swap

```bash
apps run --rm -e DEADLINE_SECONDS=600 interop-setup swap   # about 2 minutes
setup swap:refund   # the refund path: Bob never commits, and Alice gets her tokens back after the deadline
```

`swap` trades 100 tokens between Alice on chain `6565` and Bob on chain `6566` and checks that both received them. Each
swap waits about a minute for the L1 to finalize.

To swap through the demo apps instead, give each user a separate browser profile with MetaMask, and import that
user's private key into it: accept and commit sign there, and the app adds the network.

| User  | Demo app              | Wallet                                     |
|-------|-----------------------|--------------------------------------------|
| Alice | http://localhost:4004 | 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC |
| Bob   | http://localhost:4005 | 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 |

Their private keys are in the wallet table under [Access the Application](#5-access-the-application). Sign in with the
wallet, or with Keycloak: `test@local.dev` for Alice and `user@local.dev` for Bob, both with the password `password`.
Either way, accept and commit still sign in MetaMask.

A swap of 100 tokens each way:

1. Alice opens **New proposal**, clicks **Add leg** for a second leg, fills both legs and clicks **Create proposal**:
   - Leg 0: source chain `6565`, destination chain `6566`, asset `TKA`, amount `100`, recipient Bob
     (`0x7099…79C8`), sender wallet Alice (`0x3C44…93BC`)
   - Leg 1: source chain `6566`, destination chain `6565`, asset `TKB`, amount `100`, recipient Alice, sender wallet
     Bob
2. Alice clicks **Accept leg 0**, and Bob clicks **Accept leg 1** once the proposal appears in his app.
3. Each user clicks **Commit my leg**, then waits about a minute for the L1 to finalize.
4. Each receiver clicks **Approve receipt of leg N**: Bob for leg 0, Alice for leg 1. They can do it any time after the
   bundles are built, and delivery waits for it.
5. The swap is done when the status reads `executed` in both apps.

To see a refund, set a short deadline in the form and let Bob not commit: once the deadline passes, Alice gets
**Refund**.

### URLs

| Service        | Instance A (`6565`)   | Instance B (`6566`)   |
|----------------|-----------------------|-----------------------|
| Demo app       | http://localhost:4004 | http://localhost:4005 |
| User Panel     | http://localhost:3001 | http://localhost:3301 |
| Admin Panel    | http://localhost:3000 | http://localhost:3300 |
| Prividium API  | http://localhost:8000 | http://localhost:8300 |
| Block Explorer | http://localhost:3010 | http://localhost:3310 |
| L2 RPC         | http://localhost:3050 | http://localhost:3051 |

The L1 RPC is http://localhost:5010.

### Stop and Reset

```bash
apps stop && deps stop            # pause, keeping all state
apps down -v && deps down -v      # remove everything
```

After `down -v`, repeat steps 1 and 2.

## Troubleshooting

### `zksyncos` keeps restarting with `BlockOutOfRangeError`

The log shows lines like these:

```
failed to init CommittedBatchProvider: failed to find live L1 commit block for batch 15
BlockOutOfRangeError: block height is 796 but requested was 99
```

On startup, the sequencer reads old blocks from the local L1. To save disk, the local L1 keeps history for only its 512 most
recent blocks, under two hours. Restarting the sequencer after the stack has run that long hits this. Run the reset
below. To avoid it, see [Running for Longer Sessions](#running-for-longer-sessions).

### `l1` keeps restarting with `EOF while parsing`

The log shows a line like this:

```
error: invalid value '/home/foundry/l1state/state.json' for '--state <PATH>': failed to parse json file: ... EOF while parsing
```

The L1 state file was cut short. This happens when Docker stops before the L1 finishes saving, for example when the
machine sleeps or Docker Desktop quits. Run the reset below. The Geth L1 in
[Running for Longer Sessions](#running-for-longer-sessions) does not have this problem.

### `zksyncos` keeps restarting with `does not match L1 pubdata content`

The log shows a line like this:

```
l1_sender.expected_pubdata_content=LogsOnly does not match L1 pubdata content FullPubdata
```

The L1 data in your volumes comes from an older version of this repository, where the local chain published full
pubdata. Run the reset below.

### Reset

The local chain is a disposable sandbox. A reset deletes all its data and starts a fresh chain:

```bash
docker compose down -v
docker compose up -d
```

Then wait for the API and seed again ([steps 3 and 4](#3-wait-for-the-api)).

### Slow startup on Apple Silicon

The Prividium images are built for `linux/amd64`, so Docker Desktop runs them under emulation. Turn on **Use Rosetta for
x86_64/amd64 emulation** in Docker Desktop settings for the best speed.

### Webhook service logs `Unauthorized`

The seed step has not run. Run [step 4](#4-seed-users-and-services).

### `Bind for 0.0.0.0:<port> failed: port is already allocated`

Another program uses one of the ports listed in [Prerequisites](#prerequisites). Stop it and run `docker compose up -d`
again.

### `unauthorized` or `denied` when pulling images

Log in to the registry again ([step 1](#1-authenticate-with-docker-registry)). If it still fails, ask the Matter Labs team to
check your registry access.
