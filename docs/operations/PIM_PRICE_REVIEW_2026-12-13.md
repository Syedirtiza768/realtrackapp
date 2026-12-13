# PIM price review — 2026-12-13

The local PIM readiness export contains 103,469 USD asking-price rows. The prior deep review identified 12,731 near-ready candidates. These records still need actual photo, price and marketplace review before release.

| Asking-price band | All export rows | Near-ready candidates |
| --- | ---: | ---: |
| Below $40 | 10,386 | 25 |
| $40–$59.99 | 9,186 | 1,060 |
| $60–$93.00 | 22,618 | 2,888 |
| $93.01–$95.00, excluding $93.99 | 3,109 | 912 |
| Exactly $93.99 | 15,659 | 2,206 |
| Above $95.00 | 42,511 | 5,640 |
| Total | 103,469 | 12,731 |

$93.99 is the most common asking price and accounts for 15.1% of the full export. The 2,888 near-ready candidates priced $60–$93 lead the review queue, followed by the $93.99 cluster and above-$95 candidates. A pricing band controls review order only.

The generated `PIM_Price_Review_Queue_2026-12-13.csv` contains one row per near-ready SKU and an exact `SKU` column accepted by **PIM → Store reconciliation**. It keeps the asking price and observed-sale fields separate. The export contains no order history, so the queue leaves observed prices, counts and evidence blank. In a staged store draft, **Recorded eBay sales for this SKU** shows qualifying imported orders for that store. Supplement it with external sold comparables when market coverage is needed.

The counts come from `pim/pim_products_ebay_readiness.csv` (SHA-256 `402815f05d787252a6e962bcb42b980c4451e72f35e74dfedfb6329c48c70012`) and `pim/pim_products_candidates_near_ready.csv` (SHA-256 `dd8b67b02e04c63c232fce4a5113588337d8d79b64761ba3493e4933e4db364e`).
