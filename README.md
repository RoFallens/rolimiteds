# RoLimiteds

Guess Roblox limited values, call trades and prove you're OG. A free, open-source fan game built on real Rolimons values, updated every hour.

🌐 **Play:** https://rolimiteds.pro

## Modes

- **Ranked** – race for the weekly leaderboard, 10 seconds per question
- **Over or Under** – is the value over or under the number?
- **Worth More** – pick the more valuable limited
- **W or L Trade** – is the trade a W or an L?
- **Daily Challenge** – 10 questions, the same for everyone, one try a day
- **How OG Are You?** – old games, old limiteds, old Roblox
- **Game Quiz** – endless questions about well-known games
- **Game of the Day** – vote for the best classic Roblox game

## Tech

- Plain HTML, CSS and JavaScript (no framework)
- Item data stored as JSON (`data.json`, `news.json`, `data/`)
- GitHub Actions (`.github/workflows`) and scripts (`scripts/`) refresh the values every hour
- Hosted on GitHub Pages with a custom domain

## Run locally

```bash
git clone https://github.com/RoFallens/rolimiteds.git
cd rolimiteds
python -m http.server 8000
# then open http://localhost:8000
```

## Contributing

Ideas, bug reports and pull requests are welcome! Open an issue to get started.

## License

MIT – see [LICENSE](LICENSE).

---

Not affiliated with Roblox Corporation or Rolimons.
