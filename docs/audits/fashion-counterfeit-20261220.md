# Fashion listings: counterfeit and misrepresentation check (2026-12-20)

Aggregate results only. Listing-level detail stays in the owner's local output folder.

## Coverage

- Active fashion listings on prod, across the three fashion stores: **64,806**.
- Text rules on all 64,806: **5,654 flagged**.
- Agent text review of the flagged set: **5,654 of 5,654** (two checked by hand).
- Photo review of AWS-hosted photos: **1,312 listings** (991 flagged, 321 luxury-titled), 2,624 photos.
- **52,454 listings (81%) have no AWS copy** of their photos. Their photos are on eBay's image host only, which was excluded, so they have no photo check.
- Control on 300 random unflagged listings: text review only.

## Results

| Tier | Count | Notes |
|---|---|---|
| Counterfeit, confirmed by photo | 1 | Medusa sweatshirt with a misspelt "VERSACE" wordmark |
| Authenticity check | 23 | Needs the item in hand or a re-photo |
| Label mismatch | 2 | Listing names one brand; garment label names another |
| Misrepresented (text) | 569 | Mostly "New" in title with a pre-owned condition |
| Needs photo check, no photo available | 244 | Luxury or branded items with no AWS copy |
| Photo mismatch (triage) | 23 | Mostly catalogue or model shots |

Control (300 unflagged): 0 counterfeit, 4 misrepresented, 7 designer labels sold new with tags that the rules do not cover.

## Gaps

1. Photo coverage is 19% of fashion listings. The rest have no AWS copy.
2. The rules hold no price floors for mid-luxury designer labels (for example Stella McCartney, Paul Smith).
3. Photo verdicts are triage from 640px copies, not authentication.

## Next steps

- Hold the confirmed counterfeit and the label-mismatch listings on eBay (needs owner approval).
- Get the authenticity-check items in hand or re-photographed.
- Fix the New-vs-pre-owned conflicts.
- Decide how to cover the eBay-hosted-only photos.
