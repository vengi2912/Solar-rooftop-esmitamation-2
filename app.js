/* ---------------------------------------------------------------
   Rooftop Solar Estimator
   - Parses a KML building footprint
   - Computes usable roof area and panel count
   - Pulls long-term-average solar irradiance & temperature from
     the free NASA POWER climatology API (no key required)
   - Estimates daily/monthly/annual energy yield and system cost
   ------------------------------------------------------------- */

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const DAYS_IN_MONTH = [31,28,31,30,31,30,31,31,30,31,30,31];

let state = {
  footprintAreaM2: null,
  polygons: [],
  climatology: null,
  results: null,
};

let map, footprintLayer;

function initMap(){
  map = L.map('map', {zoomControl:true, attributionControl:false}).setView([20,0], 2);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:21}).addTo(map);
}
initMap();

// ---------- KML parsing ----------
function parseKML(text){
  const xml = new DOMParser().parseFromString(text, "text/xml");
  const coordEls = xml.getElementsByTagName("coordinates");
  const polygons = [];
  for (const el of coordEls){
    const raw = el.textContent.trim();
    if (!raw) continue;
    const pts = raw.split(/\s+/).map(triplet => {
      const [lon, lat] = triplet.split(",").map(Number);
      return [lon, lat];
    }).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (pts.length >= 3) polygons.push(pts);
  }
  return polygons;
}

// Equirectangular projection centered on the polygon, then shoelace area (m^2)
function polygonAreaM2(pts){
  const lat0 = pts.reduce((s,p)=>s+p[1],0)/pts.length;
  const R = 6371000;
  const toXY = ([lon,lat]) => {
    const x = (lon - pts[0][0]) * Math.PI/180 * R * Math.cos(lat0*Math.PI/180);
    const y = (lat - lat0) * Math.PI/180 * R;
    return [x,y];
  };
  const xy = pts.map(toXY);
  let area = 0;
  for (let i=0;i<xy.length;i++){
    const [x1,y1] = xy[i];
    const [x2,y2] = xy[(i+1)%xy.length];
    area += x1*y2 - x2*y1;
  }
  return Math.abs(area/2);
}

function polygonToLatLngs(pts){
  return pts.map(([lon,lat]) => [lat,lon]);
}

document.getElementById('kmlFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const polygons = parseKML(text);
  if (polygons.length === 0){
    document.getElementById('kmlHint').textContent = "No polygon found in this KML — export the rooftop as a Polygon placemark.";
    return;
  }
  state.polygons = polygons;
  const totalArea = polygons.reduce((s,p)=>s+polygonAreaM2(p),0);
  state.footprintAreaM2 = totalArea;

  document.getElementById('areaReadout').textContent =
    `Footprint area — ${totalArea.toFixed(1)} m² (${(totalArea*10.764).toFixed(0)} sq ft) across ${polygons.length} polygon(s)`;

  if (footprintLayer) map.removeLayer(footprintLayer);
  footprintLayer = L.layerGroup(polygons.map(p => L.polygon(polygonToLatLngs(p), {color:'#E8A33D', weight:2, fillColor:'#3FB8AF', fillOpacity:0.25})));
  footprintLayer.addTo(map);
  const bounds = footprintLayer.getBounds();
  map.fitBounds(bounds, {padding:[20,20]});

  // Autofill lat/lon from footprint centroid if empty
  const center = bounds.getCenter();
  if (!document.getElementById('lat').value) document.getElementById('lat').value = center.lat.toFixed(6);
  if (!document.getElementById('lon').value) document.getElementById('lon').value = center.lng.toFixed(6);

  checkReady();
});

['lat','lon'].forEach(id => document.getElementById(id).addEventListener('input', checkReady));

function checkReady(){
  const lat = document.getElementById('lat').value;
  const lon = document.getElementById('lon').value;
  const ready = lat !== "" && lon !== "" && state.footprintAreaM2;
  document.getElementById('runBtn').disabled = !ready;
}

document.getElementById('packing').addEventListener('input', e => {
  document.getElementById('packingVal').textContent = Math.round(e.target.value*100) + "%";
});
document.getElementById('prBase').addEventListener('input', e => {
  document.getElementById('prVal').textContent = Math.round(e.target.value*100) + "%";
});

// ---------- NASA POWER climatology fetch ----------
async function fetchClimatology(lat, lon){
  const url = `https://power.larc.nasa.gov/api/temporal/climatology/point?parameters=ALLSKY_SFC_SW_DWN,T2M&community=RE&longitude=${lon}&latitude=${lat}&format=JSON`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("NASA POWER API request failed (" + res.status + ")");
  const json = await res.json();
  const params = json.properties.parameter;
  const ghi = params.ALLSKY_SFC_SW_DWN; // kWh/m2/day, monthly averages across full record + ANN
  const temp = params.T2M; // deg C
  const monthly = MONTHS.map((m, i) => {
    const key = String(i+1).padStart(2,"0");
    return { month: m, ghi: ghi[key], temp: temp[key] };
  });
  return { monthly, source: json };
}

// ---------- Core computation ----------
function computeResults(areaM2, monthlyClimatology, params){
  const { panelW, panelArea, packing, prBase, costPerWatt, tariff } = params;
  const usableArea = areaM2 * packing;
  const numPanels = Math.floor(usableArea / panelArea);
  const capacityKW = numPanels * panelW / 1000;

  const tempCoeff = -0.0035; // per °C, typical crystalline silicon
  const rows = monthlyClimatology.map((m, i) => {
    const cellTemp = m.temp + 20; // rough NOCT-based estimate above ambient
    const tempFactor = 1 + tempCoeff * (cellTemp - 25);
    const pr = Math.max(0.4, prBase * tempFactor);
    const dailyKWh = capacityKW * m.ghi * pr;
    const monthlyKWh = dailyKWh * DAYS_IN_MONTH[i];
    return { month: m.month, ghi: m.ghi, temp: m.temp, pr, dailyKWh, monthlyKWh };
  });

  const annualKWh = rows.reduce((s,r)=>s+r.monthlyKWh, 0);
  const avgDailyKWh = annualKWh / 365;
  const avgMonthlyKWh = annualKWh / 12;
  const systemCost = capacityKW * 1000 * costPerWatt;
  const annualSavings = annualKWh * tariff;
  const paybackYears = annualSavings > 0 ? systemCost / annualSavings : null;

  const avgPeakSunHours = monthlyClimatology.reduce((s,m)=>s+m.ghi,0) / monthlyClimatology.length;
  const best = rows.reduce((a,b)=> b.monthlyKWh > a.monthlyKWh ? b : a);
  const worst = rows.reduce((a,b)=> b.monthlyKWh < a.monthlyKWh ? b : a);

  // Environmental impact (typical grid-average factors, adjustable at the source)
  const gridEmissionFactor = 0.71; // kg CO2 per kWh, global grid average ballpark
  const co2AvoidedKg = annualKWh * gridEmissionFactor;
  const treesEquivalent = co2AvoidedKg / 21; // ~21 kg CO2 absorbed per mature tree per year
  const carKmOffset = co2AvoidedKg / 0.12; // ~0.12 kg CO2 per km for an average passenger car

  return { usableArea, numPanels, capacityKW, rows, annualKWh, avgDailyKWh, avgMonthlyKWh,
    systemCost, annualSavings, paybackYears, avgPeakSunHours, best, worst,
    co2AvoidedKg, treesEquivalent, carKmOffset, params };
}

// ---------- Rendering ----------
let monthlyChart, climateChart;

function renderResults(r){
  document.getElementById('results-panel').hidden = false;

  document.getElementById('hAnnual').textContent = Math.round(r.annualKWh).toLocaleString() + " kWh / year";
  document.getElementById('hAnnualSub').textContent =
    `${r.capacityKW.toFixed(2)} kW system · ${r.numPanels} panels · ${r.avgDailyKWh.toFixed(1)} kWh/day average`;

  document.getElementById('mPanels').textContent = r.numPanels.toLocaleString();
  document.getElementById('mCapacity').textContent = r.capacityKW.toFixed(2) + " kW";
  document.getElementById('mUsable').textContent = r.usableArea.toFixed(0) + " m²";

  document.getElementById('mDaily').textContent = r.avgDailyKWh.toFixed(1) + " kWh";
  document.getElementById('mMonthly').textContent = Math.round(r.avgMonthlyKWh).toLocaleString() + " kWh";
  document.getElementById('mPeakSun').textContent = r.avgPeakSunHours.toFixed(2) + " hrs";
  document.getElementById('mBest').textContent = `${r.best.month} · ${Math.round(r.best.monthlyKWh).toLocaleString()} kWh`;
  document.getElementById('mWorst').textContent = `${r.worst.month} · ${Math.round(r.worst.monthlyKWh).toLocaleString()} kWh`;

  document.getElementById('mCost').textContent = "$" + Math.round(r.systemCost).toLocaleString();
  document.getElementById('mSavings').textContent = "$" + Math.round(r.annualSavings).toLocaleString();
  document.getElementById('mPayback').textContent = r.paybackYears ? r.paybackYears.toFixed(1) + " yrs" : "—";

  document.getElementById('mCO2').textContent = Math.round(r.co2AvoidedKg).toLocaleString() + " kg";
  document.getElementById('mTrees').textContent = "≈ " + Math.round(r.treesEquivalent).toLocaleString();
  document.getElementById('mCar').textContent = Math.round(r.carKmOffset).toLocaleString() + " km";

  const ctx1 = document.getElementById('monthlyChart');
  if (monthlyChart) monthlyChart.destroy();
  monthlyChart = new Chart(ctx1, {
    type:'bar',
    data:{
      labels: r.rows.map(x=>x.month),
      datasets:[{ label:'Energy (kWh)', data:r.rows.map(x=>Math.round(x.monthlyKWh)), backgroundColor:'#E8A33D', borderRadius:4 }]
    },
    options:{ plugins:{legend:{display:false}}, scales:{ x:{ticks:{color:'#8A97AC'}, grid:{color:'#233047'}}, y:{ticks:{color:'#8A97AC'}, grid:{color:'#233047'}} } }
  });

  const ctx2 = document.getElementById('climateChart');
  if (climateChart) climateChart.destroy();
  climateChart = new Chart(ctx2, {
    data:{
      labels: r.rows.map(x=>x.month),
      datasets:[
        { type:'bar', label:'Irradiance (kWh/m²/day)', data:r.rows.map(x=>x.ghi), backgroundColor:'#3FB8AF', borderRadius:4, yAxisID:'y' },
        { type:'line', label:'Avg. temp (°C)', data:r.rows.map(x=>x.temp), borderColor:'#E8654B', backgroundColor:'#E8654B', yAxisID:'y1', tension:0.3 }
      ]
    },
    options:{
      plugins:{legend:{labels:{color:'#EAF0F6'}}},
      scales:{
        x:{ticks:{color:'#8A97AC'}, grid:{color:'#233047'}},
        y:{position:'left', ticks:{color:'#8A97AC'}, grid:{color:'#233047'}},
        y1:{position:'right', ticks:{color:'#8A97AC'}, grid:{display:false}}
      }
    }
  });

  const table = document.getElementById('monthlyTable');
  table.innerHTML = `<tr><th>Month</th><th>Irradiance (kWh/m²/day)</th><th>Avg temp (°C)</th><th>PR</th><th>Daily (kWh)</th><th>Monthly (kWh)</th></tr>` +
    r.rows.map(x => `<tr><td>${x.month}</td><td>${x.ghi.toFixed(2)}</td><td>${x.temp.toFixed(1)}</td><td>${(x.pr*100).toFixed(0)}%</td><td>${x.dailyKWh.toFixed(1)}</td><td>${Math.round(x.monthlyKWh).toLocaleString()}</td></tr>`).join("");

  document.getElementById('disclaimer').textContent =
    `Estimate based on ${r.params.numMonthsNote || 'the full multi-year NASA POWER climatological record'} for this location. Assumes ${(r.params.packing*100).toFixed(0)}% of the footprint usable for panels, ${r.params.panelW}W / ${r.params.panelArea}m² panels, and a ${(r.params.prBase*100).toFixed(0)}% base performance ratio adjusted for ambient temperature. Costs are user-supplied planning estimates, not a quote.`;
}

// ---------- Run ----------
document.getElementById('runBtn').addEventListener('click', async () => {
  const statusEl = document.getElementById('statusMsg');
  const btn = document.getElementById('runBtn');
  btn.disabled = true;
  statusEl.textContent = "Fetching solar irradiance & temperature climatology from NASA POWER…";

  const lat = parseFloat(document.getElementById('lat').value);
  const lon = parseFloat(document.getElementById('lon').value);
  const params = {
    panelW: parseFloat(document.getElementById('panelW').value),
    panelArea: parseFloat(document.getElementById('panelArea').value),
    packing: parseFloat(document.getElementById('packing').value),
    prBase: parseFloat(document.getElementById('prBase').value),
    costPerWatt: parseFloat(document.getElementById('costPerWatt').value),
    tariff: parseFloat(document.getElementById('tariff').value),
  };
  const actualPanelsVal = parseFloat(document.getElementById('actualPanels').value);
  const actualAnnualVal = parseFloat(document.getElementById('actualAnnualKWh').value);

  try{
    const clim = await fetchClimatology(lat, lon);
    state.climatology = clim;
    const results = computeResults(state.footprintAreaM2, clim.monthly, params);
    state.results = results;
    renderResults(results);
    renderComparison(results, actualPanelsVal, actualAnnualVal, params.panelW);
    statusEl.textContent = "Done. Scroll down for the full breakdown and report download.";
  }catch(err){
    statusEl.textContent = "Error: " + err.message + ". Check your network settings if requests are blocked.";
  }finally{
    btn.disabled = false;
  }
});

function renderComparison(r, actualPanels, actualAnnualKWh, panelW){
  const card = document.getElementById('compareCard');
  if (!actualPanels || actualPanels <= 0){ card.hidden = true; return; }
  card.hidden = false;

  const actualCapKW = actualPanels * panelW / 1000;
  const estYield = r.annualKWh / r.capacityKW;
  const actYield = actualAnnualKWh > 0 ? actualAnnualKWh / actualCapKW : null;

  document.getElementById('cEstPanels').textContent = r.numPanels.toLocaleString();
  document.getElementById('cEstCap').textContent = r.capacityKW.toFixed(2);
  document.getElementById('cEstAnnual').textContent = Math.round(r.annualKWh).toLocaleString();
  document.getElementById('cEstYield').textContent = estYield.toFixed(0);

  document.getElementById('cActPanels').textContent = actualPanels.toLocaleString();
  document.getElementById('cActCap').textContent = actualCapKW.toFixed(2);
  document.getElementById('cActAnnual').textContent = actualAnnualKWh > 0 ? Math.round(actualAnnualKWh).toLocaleString() : "—";
  document.getElementById('cActYield').textContent = actYield ? actYield.toFixed(0) : "—";

  const panelDiffPct = ((r.numPanels - actualPanels) / actualPanels * 100);
  let msg = `The model's panel-count estimate is ${Math.abs(panelDiffPct).toFixed(0)}% ${panelDiffPct >= 0 ? "higher" : "lower"} than the actual installed count — real installations usually leave extra margin for walkways, shading, vents, and mounting-frame setbacks that a flat-footprint model doesn't see.`;
  if (actYield){
    const yieldDiffPct = ((estYield - actYield) / actYield * 100);
    msg += ` Specific yield: model predicts ${estYield.toFixed(0)} kWh/kWp/yr vs ${actYield.toFixed(0)} kWh/kWp/yr actual (${yieldDiffPct >= 0 ? "+" : ""}${yieldDiffPct.toFixed(0)}%) — differences come from real-world shading, orientation/tilt, panel degradation, inverter downtime, and the specific weather of the monitored year vs. the long-term NASA POWER average used here.`;
  }
  document.getElementById('compareDelta').textContent = msg;
}

// ---------- Exports ----------
document.getElementById('downloadCsv').addEventListener('click', () => {
  const r = state.results;
  if (!r) return;
  let csv = "Month,Irradiance (kWh/m2/day),Avg Temp (C),Performance Ratio,Daily Energy (kWh),Monthly Energy (kWh)\n";
  r.rows.forEach(x => {
    csv += `${x.month},${x.ghi.toFixed(3)},${x.temp.toFixed(2)},${x.pr.toFixed(3)},${x.dailyKWh.toFixed(2)},${x.monthlyKWh.toFixed(1)}\n`;
  });
  csv += `\nFootprint area (m2),${state.footprintAreaM2.toFixed(1)}\nUsable area (m2),${r.usableArea.toFixed(1)}\nPanel count,${r.numPanels}\nSystem capacity (kW),${r.capacityKW.toFixed(2)}\nAnnual energy (kWh),${r.annualKWh.toFixed(0)}\nEstimated system cost ($),${r.systemCost.toFixed(0)}\nSimple payback (years),${r.paybackYears ? r.paybackYears.toFixed(1) : "n/a"}\n`;
  const blob = new Blob([csv], {type:'text/csv'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = "solar_estimate_monthly.csv";
  a.click();
});

document.getElementById('downloadPdf').addEventListener('click', () => {
  const r = state.results;
  if (!r) return;
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();
  const lat = document.getElementById('lat').value, lon = document.getElementById('lon').value;
  let y = 18;
  doc.setFontSize(16); doc.text("Rooftop Solar Feasibility Report", 14, y); y+=8;
  doc.setFontSize(10); doc.text(`Site: ${lat}, ${lon}`, 14, y); y+=6;
  doc.text(`Generated: ${new Date().toLocaleString()}`, 14, y); y+=10;

  doc.setFontSize(12); doc.text("Roof & System", 14, y); y+=7;
  doc.setFontSize(10);
  const lines = [
    `Footprint area: ${state.footprintAreaM2.toFixed(1)} m²`,
    `Usable roof area (${(r.params.packing*100).toFixed(0)}%): ${r.usableArea.toFixed(1)} m²`,
    `Panel spec: ${r.params.panelW} W, ${r.params.panelArea} m² each`,
    `Panels installable: ${r.numPanels}`,
    `System capacity: ${r.capacityKW.toFixed(2)} kW`,
  ];
  lines.forEach(l => { doc.text(l, 14, y); y+=6; });
  y+=4;

  doc.setFontSize(12); doc.text("Energy Yield (NASA POWER climatology)", 14, y); y+=7;
  doc.setFontSize(10);
  doc.text(`Average daily output: ${r.avgDailyKWh.toFixed(1)} kWh/day`, 14, y); y+=6;
  doc.text(`Annual output: ${Math.round(r.annualKWh).toLocaleString()} kWh/year`, 14, y); y+=8;

  doc.setFontSize(9);
  doc.text("Month   GHI(kWh/m2/d)  Temp(C)  PR    Daily(kWh)  Monthly(kWh)", 14, y); y+=5;
  r.rows.forEach(x=>{
    doc.text(`${x.month.padEnd(7)} ${x.ghi.toFixed(2).padStart(10)}   ${x.temp.toFixed(1).padStart(6)}  ${(x.pr*100).toFixed(0).padStart(3)}%  ${x.dailyKWh.toFixed(1).padStart(9)}   ${Math.round(x.monthlyKWh).toString().padStart(8)}`, 14, y);
    y+=5;
  });
  y+=6;

  doc.setFontSize(12); doc.text("Cost Estimate", 14, y); y+=7;
  doc.setFontSize(10);
  doc.text(`Installed cost: $${r.params.costPerWatt.toFixed(2)}/W  →  Total: $${Math.round(r.systemCost).toLocaleString()}`, 14, y); y+=6;
  doc.text(`Electricity tariff: $${r.params.tariff.toFixed(2)}/kWh  →  Annual savings: $${Math.round(r.annualSavings).toLocaleString()}`, 14, y); y+=6;
  doc.text(`Simple payback: ${r.paybackYears ? r.paybackYears.toFixed(1)+" years" : "n/a"}`, 14, y); y+=10;

  doc.setFontSize(12); doc.text("Environmental Impact", 14, y); y+=7;
  doc.setFontSize(10);
  doc.text(`CO2 avoided: ${Math.round(r.co2AvoidedKg).toLocaleString()} kg/year  (~${Math.round(r.treesEquivalent)} trees, ~${Math.round(r.carKmOffset).toLocaleString()} car-km)`, 14, y); y+=6;
  doc.text(`Best month: ${r.best.month} (${Math.round(r.best.monthlyKWh).toLocaleString()} kWh)   Weakest month: ${r.worst.month} (${Math.round(r.worst.monthlyKWh).toLocaleString()} kWh)`, 14, y); y+=10;

  doc.setFontSize(8);
  doc.text("Data: NASA POWER (power.larc.nasa.gov), free public API, multi-year climatology.", 14, y); y+=4;
  doc.text("Panel count and yield are engineering estimates from a 2D footprint; verify with a site survey", 14, y); y+=4;
  doc.text("and a licensed installer before purchase. Costs are planning-level, not a quote.", 14, y);

  doc.save("solar_feasibility_report.pdf");
});
