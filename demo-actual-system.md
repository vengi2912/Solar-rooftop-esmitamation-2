# Demo: "Already has solar" comparison dataset

This is an **illustrative example**, not a specific verified real building — use it to test the app's *"Compare with actual system"* feature end-to-end before you have your own KML + real installation numbers.

## Site
- Footprint: `demo-existing-solar.kml` (same shape as `sample-footprint.kml`, ~1,450 m²)
- Location: Bengaluru, India — lat `12.971650`, lon `77.594600`
- Building type: mid-size commercial rooftop (warehouse / office block)

## How to run the demo

1. Upload `demo-existing-solar.kml` in the app (lat/lon auto-fills from it).
2. Leave panel spec at the defaults (550 W, 2.58 m²) and click **Run estimate** first, so you can see the model's own prediction on its own.
3. Then scroll up, fill in **Compare with actual system**:
   - Actual panels installed: `340`
   - Actual annual generation (kWh): `271500`
4. Click **Run estimate** again — the **"Model estimate vs actual installed system"** card appears with both sides + a plain-language explanation of the gap.

## Why these numbers

Representative, realistic-but-illustrative figures for a ~1,450 m² commercial roof in Bengaluru:

| | Value | Basis |
|---|---|---|
| Actual panels installed | 340 × 550 W | Typically fewer than a flat-footprint model predicts — real installs lose area to walkways, vents, parapet setbacks, and shading |
| Actual capacity | 187 kW | 340 × 550 W |
| Actual monitored annual generation | 271,500 kWh/yr | Specific yield ≈ 1,452 kWh/kWp/yr, a realistic long-term average for Bengaluru (typical Indian range: 1,400–1,600 kWh/kWp/yr depending on shading, soiling, and orientation) |

The app's own model (at default assumptions: 65% usable roof, 78% base performance ratio) will land close to but not identical to these numbers — that gap is the point of the comparison, and the app explains the likely causes (setbacks, orientation, degradation, weather-year variance) automatically once you fill in the actual figures.

## Using this with a real building later

Once you have your own building's KML and, if it already has solar, its real panel count and a year of monitored generation (from the inverter's app or utility bills), replace these numbers with the real ones — the comparison card works exactly the same way.
