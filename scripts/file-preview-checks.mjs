import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const dashboard = createRequire(new URL("../apps/dashboard/package.json", import.meta.url));
const { zipSync } = dashboard("fflate");

// Small two-page vector PDF. Keep the fixture local so this works with no
// external fonts or document service.
function documentData(last = "1 0 0") {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    ...[5, 6].map(
      (i) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 220 160] /Resources << >> /Contents ${i} 0 R >>`,
    ),
    ...["0 0 1", last].map((fill) => {
      const body = `${fill} rg 10 10 200 140 re f\n`;
      return `<< /Length ${body.length} >>\nstream\n${body}endstream`;
    }),
  ];
  let pdf = "%PDF-1.6\n";
  let xref = "xref\n0 7\n0000000000 65535 f \n";
  for (const [i, obj] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  return Buffer.from(
    `${pdf}${xref}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
  );
}
function tone() {
  const bytes = Buffer.alloc(8044);
  bytes.write("RIFF");
  bytes.writeUInt32LE(8036, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(8000, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(8000, 40);
  for (let i = 44; i < 8044; i++) bytes[i] = Math.round(128 + Math.sin(i * 0.3) * 90);
  return bytes;
}
export async function filePreviewChecks(page, { server, dashboard: site }) {
  const headers = { Origin: server };
  const created = await page.request.post(`${server}/api/canvases`, {
    headers,
    data: { title: "Preview samples" },
  });
  assert.ok(created.ok());
  const { id } = await created.json();
  const base = `${server}/api/canvases/${id}`;
  const put = async (path, data) => {
    const response = await page.request.put(`${base}/draft/file?path=${encodeURIComponent(path)}`, {
      headers,
      data,
    });
    assert.ok(response.ok(), `${path} upload ${response.status()}`);
  };
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tree = page.getByRole("list", { name: "Draft files" });
  const select = async (path) => {
    if (!(await tree.isVisible()))
      await page
        .getByRole("group", { name: "Editor panes" })
        .getByRole("button", { name: "Files", exact: true })
        .click();
    await tree.getByText(path, { exact: true }).click();
  };
  await put("index.html", "<h1>Test</h1>");
  await put(
    "readme.md",
    "# Field notes\n\n![skip](https://external.invalid/file.png)\n\n<script>window.exposed=true</script>",
  );
  await put("config.json", '{"sites":["Pinewood"]}');
  await put("cities.csv", "City,Count\nPortland,42\nOslo,2");
  await put("brief.pdf", documentData());
  await put("samples.zip", Buffer.from(zipSync({ "samples/file.txt": Buffer.from("plain file") })));
  await put(
    "type.woff2",
    await readFile(
      dashboard.resolve("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2"),
    ),
  );
  await put("tone.wav", tone());
  await page.setViewportSize({ width: 1240, height: 800 });
  await page.goto(`${site}/canvases/${id}/editor`);
  await tree.waitFor();
  await select("readme.md");
  await page.getByRole("heading", { name: "Field notes" }).waitFor();
  assert.equal(await page.locator("article img,article script").count(), 0);
  await button("Edit source").click();
  await page
    .locator(".cm-content")
    .getByText(/Field notes/)
    .first()
    .waitFor();
  await select("cities.csv");
  await button("Count").click();
  assert.equal(await page.locator("tbody td").first().textContent(), "Oslo");
  await select("config.json");
  await page.getByRole("button", { name: /sites/ }).click();
  await page.getByText('"Pinewood"').waitFor();
  await select("samples.zip");
  await page.getByText("samples/file.txt").waitFor();
  await select("type.woff2");
  await page.getByRole("textbox", { name: "Specimen text" }).fill("Local font");
  await page.getByText("Local font", { exact: true }).waitFor();
  await select("tone.wav");
  await button("Show waveform").click();
  await page.getByRole("slider", { name: "Seek waveform" }).waitFor();
  await select("brief.pdf");
  await page.locator('[aria-label="PDF page 1"] canvas').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => {
    const canvas = document.querySelector('[aria-label="PDF page 1"] canvas');
    return canvas && canvas.clientWidth > 180 && canvas.clientWidth < 390;
  });
  await button("Next").click();
  await page.locator('[aria-label="PDF page 2"] canvas').waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  console.log("Local Markdown, source, table, JSON, ZIP, font, waveform and two PDF pages passed");
  // Two revisions, an animated GIF and an SVG with authored script. Nothing
  // should execute on the editor origin when images appear in the gallery.
  const svg = (color) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><circle cx="320" cy="180" r="165" fill="${color}"/><script>window.parent.postMessage("svg-executed","*")</script></svg>`;
  await put("graphic.svg", svg("teal"));
  await put("info.html", '<h1>Page</h1>\n<img src="./graphic.svg">');
  const publish = await page.request.post(`${base}/publish`, { headers, data: {} });
  assert.ok(publish.ok());
  await put("graphic.svg", svg("red"));
  const sharp = dashboard("sharp");
  const frames = Buffer.alloc(64 * 64 * 3 * 2);
  frames.fill(185, 0, 64 * 64 * 3);
  const gif = await sharp(frames, { raw: { width: 64, height: 128, channels: 3, pageHeight: 64 } })
    .gif({ delay: [120, 120], loop: 0 })
    .toBuffer();
  await put("sample.gif", gif);
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.reload();
  await page.evaluate(() =>
    window.addEventListener("message", (e) => {
      if (e.data === "svg-executed") window.svgExecuted = true;
    }),
  );
  await button("Images (2)").click();
  await button("graphic.svg").click();
  await button("Compare live").click();
  await page.getByRole("slider", { name: "Live and draft divider" }).fill("33");
  await page.getByRole("img", { name: "Live version" }).evaluate((el) => el.decode());
  await button("Dark background").click();
  await page.getByLabel("Image zoom").selectOption("2");
  await button("Find references").click();
  await page.getByRole("button", { name: /info.html · Line 2/ }).click();
  await page.locator(".cm-focused").waitFor();
  await select("sample.gif");
  // ImageDecoder can already have painted its first frame and hidden the
  // source image. Check decoding separately from the visible playback surface.
  const sourceImage = page.getByLabel("Image preview", { exact: true }).getByAltText("sample.gif");
  await sourceImage.evaluate((el) => el.decode());
  if (await page.evaluate(() => "ImageDecoder" in window)) {
    await page.getByLabel("GIF frame").waitFor();
    await button("Pause GIF").click();
    const color = () =>
      page
        .getByLabel("GIF frame")
        .evaluate((c) => c.getContext("2d").getImageData(1, 1, 1, 1).data[0]);
    const paused = await color();
    await button("Next frame").click();
    await page.getByText(paused > 90 ? "2 / 2" : "1 / 2", { exact: true }).waitFor();
    assert.notEqual(await color(), paused);
    await button("Previous frame").click();
    await page.getByText(paused > 90 ? "1 / 2" : "2 / 2", { exact: true }).waitFor();
    assert.equal(await color(), paused);
  } else {
    await sourceImage.waitFor();
    await button("Show first frame").click();
    await page.getByLabel("GIF frame").waitFor();
  }
  await button("Play GIF").click();
  await select("graphic.svg");
  await button("Edit source").click();
  await page.locator(".cm-content").waitFor();
  assert.ok(!(await page.evaluate(() => window.svgExecuted)));
  console.log(
    "Image gallery, isolated SVG, published comparison, references and GIF controls passed",
  );
  const { versionId } = await publish.json();
  const quiet = tone();
  for (let i = 44; i < quiet.length; i++) quiet[i] = Math.round(128 + (quiet[i] - 128) * 0.3);
  await put("tone.wav", quiet);
  await put("brief.pdf", documentData("0 1 0"));
  await put("samples.zip", Buffer.from(zipSync({ "samples/file.txt": Buffer.from("other file") })));
  await put("readme.md", "# Briefing\n\n<script>window.exposed=true</script>");
  await put("config.json", '{"sites":["Harbour"]}');
  await put("cities.csv", "City,Count\nOslo,2\nPortland,45");
  await page.goto(
    site + "/canvases/" + id + "/versions?from=" + versionId + "&to=draft&path=brief.pdf",
  );
  const pair = page.getByRole("dialog", { name: "Compare versions" });
  const pick = async (path) =>
    pair.getByRole("button", { name: new RegExp("^" + path + " ") }).click();
  await pair.locator('[aria-label="Saved draft page 1"] canvas').waitFor();
  await button("Find changed pages").click();
  await pair.getByText(/^1 changed page previews/).waitFor();
  await button("Page 2").click();
  await pair.locator('[aria-label="Saved draft page 2"] canvas').waitFor();
  await button("Overlay").click();
  await button("Compare text").click();
  await pair.getByText("No selectable text on these pages.").waitFor();
  await pick("samples.zip");
  await pair.getByText("samples/file.txt", { exact: true }).waitFor();
  await pick("readme.md");
  await pair.getByRole("heading", { name: "Briefing" }).waitFor();
  assert.equal(await pair.locator("article script,article img").count(), 0);
  await pick("config.json");
  await pair.getByText("$.sites[0]", { exact: true }).waitFor();
  await pick("cities.csv");
  assert.equal(await pair.getByLabel("Match rows by").inputValue(), "City");
  assert.equal(await pair.locator("tbody tr").count(), 1);
  await pair.getByLabel("Match rows by").selectOption("");
  await page.waitForURL(/rowKey=key-/);
  await page.reload();
  assert.equal(await pair.getByLabel("Match rows by").inputValue(), "");
  await pick("tone.wav");
  await button("Show waveforms").click();
  await pair.getByLabel(/Seek waveform A/).fill("0.4");
  assert.equal(await pair.getByLabel(/Seek waveform B/).inputValue(), "0.4");
  await button("Listen B").click();
  await button("Play both").click();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("audio")].filter((el) => !el.paused && el.currentTime > 0.42)
        .length === 2,
  );
  await button("Pause both").click();
  assert.deepEqual(await pair.locator("audio").evaluateAll((els) => els.map((el) => el.muted)), [
    true,
    false,
  ]);
  console.log("Saved audio, shared waveform seek and A/B listening passed");
  await pick("graphic.svg");
  await pair.getByRole("img", { name: "SVG in Saved draft" }).waitFor();
  await button("Source").click();
  await pair.locator(".cm-content").first().waitFor();
  await pair.getByLabel("Show unchanged files").check();
  await pick("type.woff2");
  await pair.getByLabel("Shared font sample").fill("Specimen");
  assert.equal(
    await pair
      .locator("p")
      .filter({ hasText: /^Specimen$/ })
      .count(),
    2,
  );
  console.log("Compared PDF pages, ZIP metadata, Markdown, JSON, CSV, SVG and fonts");
  await page.goto(site + "/canvases/" + id + "/editor");
  // Preserve the actual sandboxed form while the editor autosaves, then
  // intentionally run the new source. No form value is copied to the parent.
  const source = (label) =>
    `<h1>${label}</h1>\n<input aria-label="Scenario">\n<script>document.body.dataset.started="yes"</script>`;
  await put("index.html", source("Morning"));
  await page.reload();
  await tree.waitFor();
  await select("index.html");
  await button("Split").click();
  await button("Run scripts").click();
  const iframe = page.frameLocator('[title="Draft preview"]');
  await iframe.getByLabel("Scenario").fill("Local value");
  const cm = page.locator(".cm-content");
  await cm.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(source("Evening"));
  await button("Run latest").waitFor();
  assert.equal(await iframe.getByLabel("Scenario").inputValue(), "Local value");
  assert.equal(await iframe.locator("h1").textContent(), "Morning");
  await button("Run latest").click();
  await iframe.getByText("Evening").waitFor();
  assert.equal(await iframe.getByLabel("Scenario").inputValue(), "");
  await button("Review and publish").click();
  const review = page.getByRole("dialog", { name: "Review before publishing" });
  await review.getByRole("button", { name: /index.html.*Changed/ }).click();
  await review.getByText("<h1>Test</h1>", { exact: true }).waitFor();
  await review.getByText("<h1>Evening</h1>", { exact: true }).waitFor();
  await review.getByRole("button", { name: "Open line 1", exact: true }).click();
  await review.waitFor({ state: "detached" });
  await page.locator(".cm-focused").waitFor();
  console.log("Sandbox state across autosave, explicit rerun and reviewed line navigation passed");
  // Transform a raster in a fresh draft. An edited copy never replaces the source.
  const art = await sharp({
    create: {
      width: 540,
      height: 360,
      channels: 4,
      background: { r: 85, g: 40, b: 205, alpha: 0.6 },
    },
  })
    .png()
    .toBuffer();
  await put("tile.png", art);
  await page.reload();
  await tree.waitFor();
  await select("tile.png");
  await button("Edit image").click();
  await button("1:1").click();
  await page.getByLabel("Resize width before rotation").fill("128");
  await page.getByRole("button", { name: /^Rotate/ }).click();
  await button("Save copy to draft").click();
  await page.getByText(/128 × 128 · WEBP/).waitFor();
  const original = await page.request.get(`${base}/draft/file?path=tile.png`);
  assert.deepEqual(await original.body(), art);
  const bytes = await page.request.get(`${base}/draft/file?path=tile-edited.webp`);
  assert.equal(bytes.status(), 200);
  assert.equal((await sharp(await bytes.body()).metadata()).width, 128);
  assert.equal(
    (await page.request.get(`${base}/published-files`).then((r) => r.json())).files.some(
      (f) => f.path === "tile-edited.webp",
    ),
    false,
  );
  console.log("Image editing, protected original and draft-only output verified");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${site}/new?method=upload`);
  await button("Choose files").waitFor();
  const archive = Buffer.from(zipSync({ "index.html": Buffer.from("keep inside") }));
  await page.locator("input[type=file]").first().setInputFiles({
    name: "Kit #1.zip",
    mimeType: "application/zip",
    buffer: archive,
  });
  await button("Host ZIP as a file").click();
  await page.getByText("directly.", { exact: false }).first().waitFor();
  await button("Create draft").click();
  await page.getByRole("heading", { name: "Your draft is ready" }).waitFor();
  await button("Refresh file").click();
  await button("Review and publish").click();
  await button("Publish canvas").click();
  await page.getByText("Your canvas is published", { exact: true }).waitFor();
  const link = page.getByText(/\/Kit%20%231\.zip$/).first();
  const address = new URL((await link.textContent()).trim());
  assert.equal(address.origin, server);
  const exact = await page.request.get(address.href);
  const root = await page.request.get(new URL(".", address).href);
  for (const response of [root, exact]) {
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["content-type"], "application/zip");
    assert.match(response.headers()["content-disposition"], /attachment/);
    assert.deepEqual(await response.body(), archive);
  }
  console.log("Mobile ZIP hosting, review, root and exact download passed");
}
