# Setup

The code is in travel-app and the data files, CLI, OpenClaw skill and Action are in
travel-data. These are the steps left for you.

## 1. Make travel-app public and turn on GitHub Pages (3 minutes)

GitHub Pages on a free account needs a public repo. travel-app only holds code (your data
stays in the private travel-data repo), like expenses-app.

1. **travel-app → Settings → General → Danger Zone → Change visibility → Public.**
2. **travel-app → Settings → Pages**: Source **Deploy from a branch**, Branch **main**, folder
   **/ (root)**, **Save**.
3. After about a minute it's live at **https://joeywee1.github.io/travel-app/**

## 2. Give the dashboard access to travel-data

Easiest: add travel-data to the token you already use for the expenses app.

1. GitHub → Settings → Developer settings → Fine-grained tokens → open **expenses-app**
   (https://github.com/settings/personal-access-tokens).
2. Repository access → also select **travel-data**. Keep Contents: Read and write. Save.
3. Open the travel dashboard on a device where the expenses app is already set up. Settings
   is filled in from the expenses app; press **Save and connect**.

(Or make a separate token limited to travel-data, Contents: Read and write, and paste it in
Settings.) Do this on the PC and on the tablet; on the tablet open the URL in Chrome → ⋮ →
**Add to home screen**.

## 3. Exchange rates

travel-data → **Actions → Weekly exchange rates → Run workflow** once. It then runs every
Monday. Until it has run, the dashboard fetches rates live.

## 4. OpenClaw (Jeeves)

On the machine that runs OpenClaw:

1. Add **travel-data** to the `openclaw` fine-grained token the same way as step 2.
2. Clone and check it works:
   ```
   git clone https://x-access-token:YOUR_OPENCLAW_TOKEN@github.com/JoeyWee1/travel-data.git ~/travel-data
   cd ~/travel-data
   git config user.name "OpenClaw"
   git config user.email "openclaw@localhost"
   node tools/travel.mjs types
   ```
3. Install the skill:
   ```
   cp -r ~/travel-data/openclaw/travel-planner ~/.openclaw/workspace/skills/
   openclaw skills list        # should list travel-planner
   ```
   If it doesn't appear, run `openclaw gateway restart` or send `/new`.
4. The research step uses OpenClaw's web search and fetch tools, so make sure those are
   enabled for the agent.
5. Try it: "Add Bergen Leprosy Museum", then "What is there to do near Bergen?", then
   "Add it to a trip called Norway 2027".

## Your Excel files

Open the dashboard's **Import** tab, or send the file to Jeeves and ask it to import it.
Columns are matched by their headings (Name, Type or Category, City, Country, Lat, Long,
Price, Currency, Opening hours, Link, Notes, ...). Transport rows can have a Mode column and a
"Connects" column listing station names separated by `;` (stations must be earlier rows or
already saved).
