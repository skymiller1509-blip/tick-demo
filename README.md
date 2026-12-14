# Tick

Book a video call with a tutor or expert and pay by the second over Fiber Network.

The expert sets a per-minute rate and shares a link. The client joins. While both are on the call, the client's Fiber node pays the expert's node every 10 seconds for the seconds used. When either person hangs up, the clock stops and Tick pays for the last few seconds. Nothing is paid up front, so there is nothing to refund.

## How it uses Fiber

Tick's server talks to two Fiber nodes (fnn v0.10.1) over JSON-RPC:

| Step | RPC call | Node |
|---|---|---|
| Find each other | `node_info` | both |
| Check the client's balance before each payment | `list_channels` with the expert's `pubkey` | client |
| Bill one tick | `new_invoice` (amount in shannons, `currency: Fibt`) | expert |
| Pay it | `send_payment` with the invoice | client |
| Wait for it to settle | `get_payment` until `Success` or `Failed` | client |
| Confirm the expert got paid | `get_invoice`, status `Paid` | expert |

Set `TICK_PAY_MODE=keysend` to skip invoices: the client node calls `send_payment` with `target_pubkey`, `amount` and `keysend: true`. Invoice mode is the default because the expert's own node confirms each payment, which is the receipt both sides can trust.

Method names and params come from the fnn v0.10.1 RPC reference: <https://github.com/nervosnetwork/fiber/blob/v0.10.1/crates/fiber-lib/src/rpc/README.md> and the Basic Transfer guide: <https://www.fiber.world/docs/quick-start/basic-transfer>.

The code that matters:

- `lib/fiber-rpc.js`: the JSON-RPC client (about 60 lines)
- `lib/payers.js`: `LivePayer` (real nodes) and `MockPayer` (simulated)
- `lib/sessions.js`: the meter: when to start, what to pay, pause, hang-up
- `server.js`: HTTP API and static files
- `public/`: the web app (plain HTML, CSS, JS)

## Run it in MOCK mode (no Fiber node needed)

Needs Node.js 20 or newer.

```
npm install
npm start
```

Open http://localhost:3000. Create a call, open the client link in a second browser window, join from both. A yellow banner says MOCK MODE: payments, hashes and balances are simulated. In mock mode there is a "make the next payment fail" link so you can see the pause and resume flow.

## Run it in LIVE mode (two Fiber testnet nodes)

These steps follow the official guides: [Run a Native Node](https://www.fiber.world/docs/quick-start/run-a-node/rust) and [Basic Transfer](https://www.fiber.world/docs/quick-start/basic-transfer). Use testnet only.

1. **Get fnn v0.10.1.** Download the portable archive for your machine from <https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1> and extract it. You also need `ckb-cli` (<https://github.com/nervosnetwork/ckb-cli/releases>).

2. **Make two node folders** (client = node1, expert = node2):
   ```
   mkdir -p node1 node2
   cp fnn fnn-cli node1/ && cp config/testnet/config.yml node1/config.yml
   cp fnn fnn-cli node2/ && cp config/testnet/config.yml node2/config.yml
   ```

3. **Give each node its own key.** Run `ckb-cli account new` twice and note each `lock_arg` and testnet address. In each folder:
   ```
   mkdir -p ckb
   ckb-cli account export --lock-arg <lock_arg> --extended-privkey-path ./ckb/exported-key
   head -n 1 ./ckb/exported-key | sed 's/^0x//' > ./ckb/key
   rm ./ckb/exported-key && chmod 600 ./ckb/key
   ```

4. **Fund both addresses** from the faucet: <https://faucet.nervos.org/>. Wait until the CKB arrives.

5. **Move node2 to other ports** (node1 keeps RPC 8227, P2P 8228):
   ```
   sed -i.bak 's|/ip4/0.0.0.0/tcp/8228|/ip4/127.0.0.1/tcp/8238|' node2/config.yml
   sed -i.bak 's|127.0.0.1:8227|127.0.0.1:8237|' node2/config.yml
   ```

6. **Start both nodes**, each in its own terminal. Use a strong password and keep it; fnn encrypts the key on first start.
   ```
   cd node1 && FIBER_SECRET_KEY_PASSWORD='...' RUST_LOG=info ./fnn -c config.yml -d .
   cd node2 && FIBER_SECRET_KEY_PASSWORD='...' RUST_LOG=info ./fnn -c config.yml -d .
   ```

7. **Connect and open a channel from the client to the expert** (500 CKB here):
   ```
   ./node2/fnn-cli --url http://127.0.0.1:8237 info | grep pubkey
   ./node1/fnn-cli peer connect_peer --pubkey <node2_pubkey> --address "/ip4/127.0.0.1/tcp/8238" --save false
   ./node1/fnn-cli channel open_channel --pubkey <node2_pubkey> --funding-amount 50000000000 --public true
   ./node1/fnn-cli channel list_channels
   ```
   Wait until the channel state is `ChannelReady`. Part of the funding is held back for closing the channel, so check `local_balance` for what you can spend.

8. **Try one payment by hand** (100 CKB), as in the Basic Transfer guide:
   ```
   ./node2/fnn-cli --url http://127.0.0.1:8237 invoice new_invoice --amount 10000000000 --currency Fibt --description "test"
   ./node1/fnn-cli payment send_payment --invoice <invoice_address>
   ./node1/fnn-cli payment get_payment --payment-hash <payment_hash>
   ```

9. **Start Tick in LIVE mode:**
   ```
   cp .env.example .env
   # set TICK_MODE=live; the RPC defaults already match ports 8227 and 8237
   npm run start:env
   ```
   The server prints both node pubkeys. The banner in the app turns green and says LIVE.

10. **Check the payments on the nodes** while a call runs. Copy a full hash from Tick (hover a ledger entry, or open "Payment hashes" on the receipt):
    ```
    ./node1/fnn-cli payment get_payment --payment-hash <hash>
    ./node1/fnn-cli channel list_channels
    ```
    The status should be `Success`, and the client's `local_balance` should have dropped by the receipt total.

If ticks fail with a value error, check `tlc_min_value` in `fnn-cli info` and raise the rate or `TICK_SECONDS` so each tick is above it.

**Never expose the fnn RPC ports (8227, 8237) to the internet.** The Fiber docs warn against it. Tick talks to them from the same machine.

## Configuration

See `.env.example`. The main settings:

| Variable | Default | Meaning |
|---|---|---|
| `TICK_MODE` | `mock` | `mock` or `live` |
| `TICK_SECONDS` | `10` | how often a payment goes out |
| `CLIENT_FIBER_RPC` | `http://127.0.0.1:8227` | the paying node |
| `EXPERT_FIBER_RPC` | `http://127.0.0.1:8237` | the receiving node |
| `TICK_PAY_MODE` | `invoice` | `invoice` or `keysend` |
| `VIDEO_DOMAIN` | `meet.jit.si` | Jitsi server for video; empty shows a placeholder |
| `MOCK_BALANCE_CKB` | `200` | starting balance in mock mode |

## Hosting

Tick is one small Node process that keeps calls in memory and runs the meter, so it needs a host that runs a server all the time. Static hosts such as Netlify or Vercel can't run the meter.

- **Public demo (MOCK):** deploy to any Node host, for example a Render web service: build command `npm install`, start command `npm start`, env `TICK_MODE=mock`. Free instances sleep when idle, so open the link once before judges try it.
- **LIVE with real payments:** run Tick on the same machine as the two nodes, then share it with a tunnel, for example `cloudflared tunnel --url http://localhost:3000`. Only port 3000 is shared; the node RPC ports stay private.

`npm run build` checks every file parses and copies the app into `dist/`.

## Tests

```
npm test     # 24 tests, node:test, no network
npm run lint
```

The Fiber client is tested against fake JSON-RPC servers (`test/helpers.js`) that record every request, so the tests check the exact method names and params Tick sends. One test runs a whole call over HTTP in LIVE mode against two fake nodes. No test touches a real node or testnet.

## What's real and what's mocked

| Part | Status |
|---|---|
| Meter: start when both join, pay every tick, pause, hang-up, final partial payment, end on dropped connection | Working, tested |
| Fiber RPC calls (`new_invoice`, `send_payment`, `get_payment`, `get_invoice`, `list_channels`, `node_info`) | Working. Tested on testnet on 14 Dec 2026 with two nodes: a 24-second LIVE call paid 2.4000 CKB in 3 expert-confirmed payments. |
| MOCK mode payments, hashes, balances | Simulated, clearly labelled in the app |
| Video | Jitsi iframe. `meet.jit.si` cuts embedded calls after 5 minutes; fine for a demo, not for real sessions |
| Booking calendar, accounts, expert profiles | Not built. A call is a link |
| Each user running their own node | Not yet. In this demo one server holds RPC access to both nodes (see limits) |

## Known limits

- **One server, two nodes.** For the demo, Tick's server controls both the client's and the expert's node. In a real product the client would pay from their own wallet (for example a fiber-js browser node) and the expert's node would only issue invoices.
- **Sessions live in memory.** Restarting the server forgets calls.
- **No accounts.** Anyone with the expert link can join as the expert.
- **Testnet CKB only.** Real pricing would be in a stablecoin over Fiber.
- **Dropped connections.** Each open call page checks in every second. If one side stops checking in for 15 seconds (closed tab, lost connection), Tick ends the call and pays for time up to that point. The expert's risk is at most one tick (10 s) of unpaid time.
