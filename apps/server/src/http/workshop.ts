import { strToU8, zipSync } from "fflate";

// The same small, synthetic project powers the public download and release drills.
// It needs no build, permission grants, storage, network calls or external fonts.
export const workshopFiles = {
  "index.html": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Workshop planner</title>
  <link rel="stylesheet" href="workshop.css">
  <script defer src="planner.js"></script>
</head>
<body>
  <main>
    <p class="eyebrow">Studio sessions / Room A</p>
    <h1>Workshop planner</h1>
    <p class="capacity">Capacity <strong id="capacity">124</strong> seats</p>
    <hr>
    <label for="guests">Expected guests</label>
    <input id="guests" type="number" min="0" max="99999" value="96" step="1">
    <output for="guests" aria-live="polite">28 seats left</output>
    <p>Try a guest count to plan the room. This calculator doesn't save entries.</p>
  </main>
</body>
</html>
`,
  "workshop.css": `* { box-sizing: border-box }
body { margin: 0; font: 1rem/1.5 system-ui,sans-serif; background: #f7f4eb; color: #172f27 }
main { width: min(100%,36rem); margin: clamp(1rem,9vh,6rem) auto; padding: 1.5rem }
h1 { margin: 0 0 1rem; font: 500 clamp(2.4rem,9vw,4.2rem)/1 Georgia,serif; letter-spacing: -.04em }
.eyebrow { font-weight: 650; color: #385e3d }
.capacity { font-size: 1.2rem }
hr { border: 0; border-top: 1px solid #939d91; margin-block: 2rem }
label,output { display: block; font-weight: 600 }
input { font: inherit; margin: .5rem 0 1rem; width: min(12rem,100%); padding: .8rem; color: inherit; border: 1px solid #385e3d; border-radius: .25rem }
output { font-size: 1.7rem; color: #234e35 }
`,
  "planner.js": `const guests = document.querySelector("#guests");
const capacity = Number(document.querySelector("#capacity").textContent);
function calculate() {
  const count = guests.valueAsNumber;
  const left = capacity - count;
  document.querySelector("output").textContent =
    !guests.validity.valid || !Number.isInteger(count) ? "Enter a whole number from 0 to 99,999" :
    left < 0 ? Math.abs(left) + " over capacity" :
    left === 0 ? "Room full" :
    left + (left === 1 ? " seat left" : " seats left");
}
guests.addEventListener("input", calculate);
calculate();
`,
};

export function workshopDownload() {
  const files = Object.fromEntries(
    Object.entries(workshopFiles).map(([name, value]) => [name, strToU8(value)]),
  );
  return new Response(new Uint8Array(zipSync(files, { mtime: new Date(2026, 0, 1) })), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="workshop-planner.zip"',
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
