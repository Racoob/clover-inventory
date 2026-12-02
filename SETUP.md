# Clover Inventory App: Setup Guide

This gets the app running on your phone, connected to your real Clover inventory.
It takes about 20–30 minutes the first time. Everything here is **free**.

**What you're setting up**

```
 Your phone app  ──►  Cloudflare (holds your Clover key safely)  ──►  Clover
                         └─ checks stock every 30 min ──► push alert to your phone
```

You'll do all the commands in **PowerShell** on this computer, inside the
`clover-inventory` folder. To open PowerShell there: open the folder in File
Explorer, click the address bar, type `powershell`, and press Enter.

---

## Step 1: Make a free Cloudflare account

1. Go to **https://dash.cloudflare.com/sign-up**
2. Sign up with your email and a password, then verify your email.
3. You don't need to add a website or domain. If Cloudflare asks, skip that part.

## Step 2: Install the tools (one time)

In PowerShell, in the `clover-inventory` folder, run:

```powershell
npm install
```

(Node.js is already installed on this computer. On a different computer, install
the "LTS" version from https://nodejs.org first.)

## Step 3: Connect this computer to your Cloudflare account

```powershell
npx wrangler login
```

A browser window opens. Click **Allow**. Then come back to PowerShell.

## Step 4: Create the storage for your alert settings

```powershell
npx wrangler kv namespace create INVENTORY
```

It prints something like:

```
id = "a1b2c3d4e5f6..."
```

Open `wrangler.toml` in Notepad. Find the line `id = "REPLACE_WITH_YOUR_KV_ID"`,
replace `REPLACE_WITH_YOUR_KV_ID` with the id it printed (keep the quotes), and save.

## Step 5: Choose the app password

This is what you type into the phone app. It stops anyone who finds the web address
from seeing or changing your stock, so pick something long that you don't use elsewhere.

```powershell
npx wrangler secret put APP_PASSWORD
```

It asks you to type the password and press Enter. Nothing shows while you type,
which is normal. The first time, it may also ask whether to create the Worker. Say **yes**.

## Step 6: Connect your Clover

### 6a. Get a Clover API token

1. Sign in to your Clover web dashboard (**https://www.clover.com/dashboard**) as the account owner.
2. Go to **Account & Setup** and find **API Tokens** (usually under *Business Operations*).
3. Click **Create new token** and name it something like `Inventory App`.
4. Under permissions, turn on **Inventory: Read** and **Inventory: Write**.
   Leave everything else off.
5. Click **Create** and copy the token. Treat it like a password and don't text or email it.

### 6b. Find your Merchant ID

While signed in to the Clover dashboard, look at the web address. It contains
`/m/` followed by a 13-character code, for example
`clover.com/home/m/`**`ABC123DEF4567`**`/...`. That code is your **Merchant ID**.
(It's also shown under **Account & Setup → Merchants**.)

### 6c. Save them in Cloudflare

```powershell
npx wrangler secret put CLOVER_LOCATIONS
```

When it asks for the value, paste this **on one line** with your info filled in:

```
[{"id":"main","name":"Clouds Smoke Shop","merchantId":"PASTE_MERCHANT_ID","token":"PASTE_TOKEN"}]
```

- `name` is whatever you want to see at the top of the app.
- If your Clover account is in Europe, add `,"region":"eu"` after the token,
  e.g. `..."token":"abc","region":"eu"}]`. In the US you don't need it.

## Step 7: Phone alerts (low-stock notifications)

Alerts are sent through **ntfy**, a free notification app.

1. On your phone, install **ntfy** from the App Store or Google Play.
2. Open it, tap **+** (Subscribe to topic), and make up a long random topic name,
   e.g. `mystore-stock-7f3k29xq`. *Anyone who knows this name could read your
   alerts, so make it hard to guess.* Leave the server as `ntfy.sh` and tap **Subscribe**.
3. Allow notifications for ntfy when your phone asks.
4. Back on the computer:

```powershell
npx wrangler secret put NTFY_TOPIC
```

Type the same topic name (e.g. `mystore-stock-7f3k29xq`) and press Enter.

## Step 8: Put it online

```powershell
npx wrangler deploy
```

At the end it prints your app's address, like:

```
https://clover-inventory.YOUR-NAME.workers.dev
```

## Step 9: Put it on your phone's home screen

1. Open that address on your phone.
   - **iPhone:** use **Safari**.
   - **Android:** use **Chrome**.
2. Sign in with the app password from Step 5.
3. Add it to your home screen:
   - **iPhone:** tap the **Share** button → **Add to Home Screen** → **Add**.
   - **Android:** tap the **⋮** menu → **Add to Home screen** (or **Install app**).

It now opens like a normal app.

## Step 10: Enter your back stock and check your levels

**How the app thinks about stock**

- **Shelf** = the count in Clover (what's out on the shelf).
- **Back** = boxes in the back room. Only this app keeps track of these.
- **Restock** = the shelf is at its *restock level* **and** there are boxes in the back.
  Bring out a box.
- **Reorder** = the shelf is at its *reorder level* **and** there's nothing in the back.
  Time to buy more. **You get a phone notification for these.**

**Starting levels** (change any of them by tapping an item → *Levels*):

| Category | Restock at | Reorder at | Per box |
|---|---|---|---|
| Disposable vapes | 3 | 4 | 5 |
| E-liquid | 2 | 3 | 5 |
| Pods & coils | 3 | 4 | 5 |
| Vape devices / kits | 1 | 1 | 1 |
| Wraps | 10 | 12 | 25 |
| Cigars & cigarillos | 10 | 12 | 30 |
| Papers & cones | 6 | 8 | 24 |
| Lighters | 10 | 12 | 50 |
| Glass | 1 | 1 | 1 |
| Hookah | 2 | 3 | 10 |
| Accessories | 2 | 2 | 1 |
| Anything else | 2 | 2 | 1 |

The app picks these by your Clover category name (for example, any category with
"vape" or "disposable" in it gets the vape levels).

**First time:** walk the back room and, for each item, tap it → *In the back* → **+**
once per box. For items that come in a different box size (4, 6, 10…), change
*Per box* under *Levels* and tap **Save levels**.

Tap ⚙️ → **Send test alert** to make sure notifications reach your phone.

---

## Using the app

| What you want | How |
|---|---|
| Find an item | Type in the search bar (name, SKU, or barcode number), or tap a category button |
| See what needs a box brought out | Tap the **Restock** count at the top (tap again to show everything) |
| See what needs to be bought | Tap the **Reorder** count. Items already marked as ordered aren't in this list |
| Bring a box out | Tap the item → **Move 1 box to shelf**. Or just update the shelf count (in the app or on the Clover station): when it goes up by about a box (at least half a box's worth, e.g. 3 → 8), the app takes a box off the back for you |
| Put a shipment straight on the shelf | Use **Received** in the Order section (or add the boxes to *In the back* first). Typing the new count by hand would take a box off the back by mistake |
| Shipment arrived | Tap the item → *In the back* → **+** for each box. (Or **Received** in the Order section to add the ordered amount straight to the shelf) |
| Mark something as ordered | Tap the item → type how many (optional) → **Mark ordered**. Tap the **Ordered** count to see everything on order |
| Change the shelf count | Tap the item → − / + (or type the number) → **Save to Clover** |
| Stop flagging a discontinued item | Tap the item → scroll to the bottom → **Stop reordering this item**. It won't show in Reorder or send alerts (Restock still works if boxes are left in the back). Undo with **Reorder this item again**. See all of them by tapping **Not reordering** just under the boxes at the top (it only appears once at least one item is marked; tap it again to go back). Also under ⚙️ → *Not reordering* |
| Change levels or box size | Tap the item → *Levels* → **Save levels** (that item only). **Reset to default levels** undoes it |
| Back up or open in a spreadsheet | ⚙️ → **Export spreadsheet**. On a phone, choose Save to Files, Mail or AirDrop |
| Get the newest numbers | Automatic every 2 minutes while the app is open, and whenever you reopen it. Pull down on the list or tap ↻ to refresh right away |

**Ordered clears by itself** as soon as the item's shelf count goes up from its
lowest point since you ordered it (e.g. 0 → 5, or 2 → 3), or when new boxes are added
to the back. Sales bringing the count down keep it marked as ordered.

**Reorder works out on its own** from the numbers: it goes away once the shelf is
above the reorder level or there are boxes in the back. Marking an item as ordered
also takes it off the Reorder list.

When you save a count, the app sends the *change* you made (e.g. +10), not just the
final number. So if something sells at the register while you're counting, that sale
isn't lost.

Items marked **Not tracked** don't have a stock count in Clover yet. You can set one
from the app. If Clover still doesn't count them down when they sell, turn on stock
tracking for that item in the Clover Inventory app.

---

## Adding another store later

Run Step 6 again (`npx wrangler secret put CLOVER_LOCATIONS`) and paste a list with
**both** stores, separated by a comma:

```
[{"id":"main","name":"Clouds Smoke Shop","merchantId":"AAA","token":"TOKEN1"},{"id":"store2","name":"Downtown","merchantId":"BBB","token":"TOKEN2"}]
```

Each store needs its own Clover API token (Step 6a, done in that store's dashboard).
Keep the first store's `"id":"main"` the same so its alert settings carry over.
The app then shows a store picker at the top. Nothing else to change.

## Changing things later

- **Change the app password:** `npx wrangler secret put APP_PASSWORD`
- **Replace the Clover token:** redo Step 6c.
- **Check stock more or less often:** in `wrangler.toml`, change `*/30` in
  `crons = ["*/30 * * * *"]` (e.g. `*/15` = every 15 minutes), then `npx wrangler deploy`.

## Trying it without Clover (demo mode)

If `CLOVER_LOCATIONS` isn't set, the app shows a **Demo Store** with sample items,
so you can play with it safely. To run it on this computer only:

```powershell
npx wrangler dev
```

Then open http://localhost:8787 and sign in with the password in the `.dev.vars` file.

## Troubleshooting

| Message | Fix |
|---|---|
| "Clover rejected the API token (401)" | Token is wrong or was deleted. Make a new one (Step 6a) and redo 6c. |
| "…doesn't have permission (403)" | The token needs **Inventory Read + Write**. Make a new one with both. |
| "Wrong password" | Use the password from Step 5 (or set a new one). |
| No notifications | Check the topic name matches exactly in ntfy and in Step 7, and that ntfy notifications are allowed in your phone's settings. |
| App shows "Demo Store" | `CLOVER_LOCATIONS` isn't set. Do Step 6c. |
