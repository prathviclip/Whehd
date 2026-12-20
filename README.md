# Anime Auction v2 (Free Multiplayer)

Minimalist real-time Anime Auction powered by **Node.js + Express + Socket.IO** and the free **AniList GraphQL API**.

## Free Deploy (Render.com, $0)
1. Upload these files (`package.json`, `server.js`, `README.md`, and `public/index.html`) to a new **GitHub** repository.
2. Go to [render.com](https://render.com) → **New → Web Service** → connect your GitHub repo.
3. Settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Plan:** Free
4. Open the live `https://` URL Render gives you and share it with friends!

## Local Run
```bash
npm install
npm start
# Open http://localhost:3000
```

## Game Rules
- **2P = 30**, **3P = 45**, **4P = 60** shuffled characters (15 per player).
- Sequential turn order: `P1 → P2 → P3 → (P4) → P1`.
- **$40** starting budget per player. Bidding opens at **$1**.
- **3 skips** per picker when *no one else takes* the character. At 0 skips with no takers, forced buy at **$1** (if budget allows).
- **Score Battle:** Highest total squad Power wins.
