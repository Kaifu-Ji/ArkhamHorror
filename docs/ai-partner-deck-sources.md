# AI partner deck sources: ArkhamDB #64403 / #64404

The base lists below are implemented as optional AI presets. Checked 2026-12-02; no paid benchmark was run.

## Sources

| Deck | Investigator | URL | API checked |
|---|---|---|---|
| #64403 "Zoey Samaras (Fighter)" | Zoey Samaras (02001) | https://arkhamdb.com/decklist/view/64403 | https://arkhamdb.com/api/public/decklist/64403 |
| #64404 "Rex Murphy The Clue Engine (Support)" | Rex Murphy (02002) | https://arkhamdb.com/decklist/view/64404 | https://arkhamdb.com/api/public/decklist/64404 |

Card rules were compared with local card data and the ArkhamDB cards API. The English and Chinese frontend catalogs and the engine's Starter card definitions include `60118` (Stand Together) and `60211` (Higher Education, level 0). Higher Education `02187` is a distinct card with the same title (3 XP, Permanent); match by code.

## What the sources actually are

- Both are user-written ArkhamDB decklists, created 2026-08-22 (about 12:13 and 12:59 UTC), version 1.0, with no edits since creation.
- Both are a **pair**: Zoey is the fighter and Rex is the clue support.
- Both are 33 listed cards. That is 30 deck cards, the investigator's two signature cards and one random basic weakness, which matches the local deck-size requirement of 30. The Random Basic Weakness slot must be resolved at deck build time.
- Every non-signature card is 0 XP. These are starter-level builds, not upgraded ones.

## Flags

### Not supported by the sources

1. **No upgrade guide in either deck.** There is no XP schedule, no card swap order and no campaign-progress notes. Neither list has a previous or next deck, and neither description has an upgrade section. The only "upgrade" wording is about Rex's Higher Education being a "big upgrade" to the build. The user's "升级指南" request therefore has to be written by us. It is not available from these pages.
2. **No community-proven evidence.** The pages show no linked prior or next versions and no campaign results. Win rates, playtest counts and difficulty settings are all missing. The API fields I read do not expose comment or like counts. Treat "ridiculous", "absurd" and "extremely powerful" as the author's opinion only.
3. **No slot or ammo analysis.** Hand and Arcane slot conflicts are not discussed. Zoey runs 5 Hand weapons, and Rex runs 2 Magnifying Glass plus 2 Flashlight, which are also Hand items. The AI needs its own slot-swap rules.

### Factual mismatches with official card text

- **Scene of the Crime (04103, Zoey).** The card is "play only as your first action". The Zoey guide's example turn does Engage first and Scene of the Crime as action 2, which is illegal. The guide's "hold Scene until before the kill" advice is directionally fine, but the sequencing must put Scene first. If the enemy is engaged first, Scene cannot be played that turn.
- **Higher Education (60211, Rex).** The guide says to "spend cards". The card spends **resources**, 1 per +1 willpower or +1 intellect, and only while the hand has 5 or more cards. The strategy of keeping a big hand still holds. The wording does not.
- **Survival Knife (04017).** Its counterattack only triggers after an enemy attack **deals damage** to you during the enemy phase. The guide implies it triggers on any enemy attack.
- **Quick Thinking (02229) and Rex's ability.** The "succeed by 2 or more" margin is correct for both. The guide's "by the required margin" wording is vague, so the AI should hard-code 2.

Verified as consistent with local data: Evidence! (01022, fast, after defeating an enemy, discover 1 clue), Zoey's engage-gains-resource ability, Rex's extra clue on a success by 2 or more, Dr. Milan (+1 intellect, resource after a successful investigation), Perception (draw 1 on success), Spectral Razor (adds willpower, can engage first, +damage), and Enchanted Blade 05118 (charges, empower).

## Practical use for AI improvement (suggested, not claimed by sources)

- Edit the piloting and upgrade guidance in [`partnerDecks.ts`](../ai-teammate/src/data/partnerDecks.ts). These guides and upgrade ladders are project-authored, not provided or proven by the source decklists. Guidance is advisory and never overrides a legal game option or live card text.
- Zoey's ladder buys Beat Cop (2) and Vicious Blow (2), then Charisma, Stand Together (3), Lightning Gun, and Extra Ammunition as affordable. Rex banks 5 XP for one transaction: remove both level-zero Higher Educations, buy two Pathfinders for the open main-deck slots and add the Permanent Higher Education. This preserves 30 cards without three copies of the same title. Deduction (2), Magnifying Glass (1), Charisma, and one Cryptic Research follow.
- The web validator establishes that the listed cards are implemented on the deployed engine, not that campaign wins or every tabletop deckbuilding and upgrade rule were tested live. Measure playtest results before calling the lists proven.
