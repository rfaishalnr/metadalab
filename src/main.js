import "./buffer-shim.js";
import { parseBlob } from "music-metadata-browser";
import "./style.css";

/* ============================================================
   Konfigurasi
   ============================================================ */

const CONFIG = {
  maxFileBytes: 500 * 1024 * 1024, // batas ukuran satu file audio
  maxCoverBytes: 25 * 1024 * 1024, // batas ukuran satu gambar cover
  maxFilesPerBatch: 300, // batas jumlah file per sekali upload
  maxTextLength: 2000, // batas panjang teks yang ditampilkan
};

const AUDIO_EXT = /\.(mp3|flac|m4a|mp4|wav|ogg|oga|opus|aac|wma|aiff|aif|ape|wv|mpc|dsf|dff)$/i;
const ACCEPT = ".mp3,.flac,.m4a,.mp4,.wav,.ogg,.oga,.opus,.aac,.wma,.aiff,.aif,.ape,.wv,.mpc,.dsf,.dff";
// Hanya format raster yang diizinkan. SVG sengaja tidak termasuk karena bisa memuat skrip.
const IMAGE_TYPES = { jpg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" };
const EMPTY = "-";

// Header ASF (dipakai WMA dan ASF). Parser file-type punya celah loop tak henti pada file ASF rusak,
// jadi file jenis ini ditolak sebelum diproses. Pengecekan dilakukan dari isi file, bukan nama file.
const ASF_HEADER = [0x30, 0x26, 0xb2, 0x75, 0x8e, 0x66, 0xcf, 0x11, 0xa6, 0xd9, 0x00, 0xaa, 0x00, 0x62, 0xce, 0x6c];

const $ = (selector) => document.querySelector(selector);
const state = { tracks: [], selectedId: null, filter: "", busy: false };

// Antrean memastikan batch upload diproses berurutan, sehingga file tidak hilang
// jika pengguna menambah file saat proses sebelumnya masih berjalan.
let queue = Promise.resolve();
let dragDepth = 0;

/* ============================================================
   Helper DOM aman
   Semua data dari file (judul, artis, tag) dimasukkan lewat textContent
   atau setAttribute, tidak pernah lewat innerHTML.
   ============================================================ */

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "text") node.textContent = String(value);
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// Meratakan array bertingkat dan membuang null/false, sehingga replaceChildren
// hanya menerima elemen DOM. Tanpa ini, array akan tampil sebagai teks "[object HTMLDivElement]".
function nodes(...items) {
  return items.flat(Infinity).filter((n) => n instanceof Node);
}

/* ============================================================
   Shell aplikasi (konten statis, tanpa data pengguna)
   ============================================================ */

$("#app").innerHTML = `
<header class="topbar">
  <div class="brand"><span class="brand-mark" aria-hidden="true">♪</span><span>Metadata<span class="muted">Lab</span></span></div>
  <div class="top-actions"><span class="local-pill"><i aria-hidden="true"></i> Diproses lokal</span><button id="clearAll" class="btn btn-quiet" type="button">Bersihkan</button></div>
</header>
<main>
  <section class="hero">
    <div class="eyebrow">AUDIO FILE INSPECTOR</div>
    <h1>Music Metadata <span>Extractor</span></h1>
    <p>Baca tag audio, ekstrak cover tertanam, periksa informasi teknis, lalu ekspor hasilnya.</p>
  </section>

  <section id="dropzone" class="dropzone">
    <input id="fileInput" type="file" accept="${ACCEPT}" multiple hidden />
    <div class="upload-icon" aria-hidden="true">⇧</div>
    <h2>Tarik file musik ke sini</h2>
    <p>atau pilih file dari perangkat Anda</p>
    <button id="browse" class="btn btn-primary" type="button">Pilih file audio</button>
    <small>MP3 · FLAC · M4A · WAV · OGG · OPUS · AAC · AIFF dan format lain yang didukung parser</small>
  </section>

  <section class="toolbar">
    <div><h2>Library <span id="trackCount" class="count">0</span></h2><p>File yang sudah ditambahkan</p></div>
    <div class="toolbar-actions">
      <input id="search" class="search" type="search" aria-label="Cari lagu" placeholder="Cari judul, artis, album..." />
      <button id="exportAllJson" class="btn btn-outline" type="button" disabled>Export JSON</button>
      <button id="exportAllCsv" class="btn btn-outline" type="button" disabled>Export CSV</button>
      <button id="downloadAllCovers" class="btn btn-outline" type="button" disabled>Download semua cover</button>
    </div>
  </section>

  <section class="workspace">
    <div class="track-panel">
      <div id="emptyState" class="empty-state"><div class="empty-note" aria-hidden="true">♫</div><strong>Belum ada file</strong><span>Tambahkan satu atau beberapa file audio untuk mulai membaca metadata.</span></div>
      <div id="trackList" class="track-list"></div>
    </div>
    <aside id="detailPanel" class="detail-panel"></aside>
  </section>
  <div id="status" class="status" role="status" aria-live="polite"></div>
  <footer>MetadataLab · Berjalan di browser · File audio tidak diunggah ke server</footer>
</main>
`;

// Latar cover blur. Elemen ini dibuat lewat DOM agar tidak ada string HTML tambahan.
const bgCover = h("div", { id: "bgCover", "aria-hidden": "true" }, h("img", { alt: "" }));
document.body.prepend(bgCover);
const bgImage = bgCover.querySelector("img");

const fileInput = $("#fileInput");
const dropzone = $("#dropzone");
const browse = $("#browse");

browse.addEventListener("click", () => fileInput.click());

fileInput.addEventListener("change", (e) => {
  // Salin dulu, karena FileList ikut kosong saat input dikosongkan.
  const picked = [...e.target.files];
  fileInput.value = "";
  if (picked.length) addFiles(picked);
});

const isFileDrag = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");

window.addEventListener("dragenter", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth++;
  dropzone.classList.add("dragging");
});
window.addEventListener("dragover", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); // wajib agar event drop dapat terpicu
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (e) => {
  if (!isFileDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropzone.classList.remove("dragging");
});
window.addEventListener("drop", (e) => {
  e.preventDefault(); // mencegah browser membuka file di tab baru
  dragDepth = 0;
  dropzone.classList.remove("dragging");
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) addFiles(files);
});

$("#clearAll").addEventListener("click", clearAll);
$("#search").addEventListener("input", (e) => {
  state.filter = e.target.value.trim().toLowerCase().slice(0, 200);
  renderList();
});
$("#exportAllJson").addEventListener("click", () =>
  downloadText("metadata-library.json", JSON.stringify(state.tracks.map(exportableTrack), null, 2), "application/json;charset=utf-8")
);
$("#exportAllCsv").addEventListener("click", () =>
  downloadText("metadata-library.csv", toCsv(state.tracks), "text/csv;charset=utf-8")
);
$("#downloadAllCovers").addEventListener("click", downloadAllCovers);

// Lepaskan semua object URL saat halaman ditutup agar memori kembali.
window.addEventListener("pagehide", () => state.tracks.forEach(releaseTrack));

/* ============================================================
   Status dan utilitas umum
   ============================================================ */

function setStatus(message, kind = "") {
  const el = $("#status");
  el.textContent = message;
  el.className = `status ${kind}`.trim();
}

function setBusy(on) {
  state.busy = on;
  browse.disabled = on;
  dropzone.classList.toggle("is-busy", on);
  dropzone.setAttribute("aria-busy", String(on));
}

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function clip(value, max = CONFIG.maxTextLength) {
  const s = String(value ?? "");
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function isAudio(file) {
  return file.type.startsWith("audio/") || AUDIO_EXT.test(file.name);
}

function isDuplicate(file) {
  return state.tracks.some(
    (t) => t.fileName === file.name && t.fileSize === file.size && t.lastModified === file.lastModified
  );
}

// Mendeteksi file ASF/WMA dari isi file. Dibaca 16 byte pertama saja, sehingga file besar tidak dimuat penuh.
async function isAsfFile(file) {
  const head = new Uint8Array(await file.slice(0, ASF_HEADER.length).arrayBuffer());
  return head.length === ASF_HEADER.length && ASF_HEADER.every((b, i) => head[i] === b);
}

function safe(value) {
  if (value === null || value === undefined || value === "") return EMPTY;
  if (Array.isArray(value)) return value.map((v) => (typeof v === "object" ? JSON.stringify(v) : String(v))).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return EMPTY;
  const units = ["B", "KB", "MB", "GB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 2 : 0)} ${units[i]}`;
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return EMPTY;
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
    : `${m}:${String(sec).padStart(2, "0")}`;
}

// Track dan disc berbentuk { no, of }, ditampilkan sebagai "1 / 12".
function formatPosition(v) {
  if (!v || typeof v !== "object") return v;
  const no = v.no ?? null;
  const of = v.of ?? null;
  if (no === null && of === null) return null;
  return of ? `${no ?? "?"} / ${of}` : String(no);
}

// Ringkasan nilai untuk tampilan: objek kecil ditampilkan sebagai "kunci: nilai".
function formatTagValue(v) {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return Object.entries(v)
      .map(([k, val]) => `${k}: ${safe(val)}`)
      .join(" · ");
  }
  return safe(v);
}

function slug(s) {
  return (
    String(s || "audio")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "audio"
  );
}

/* ============================================================
   Sanitasi data biner (buffer cover tidak boleh tampil atau ikut diekspor)
   ============================================================ */

function isBinary(v) {
  return (
    v instanceof Uint8Array ||
    v instanceof ArrayBuffer ||
    (v && typeof v === "object" && v.type === "Buffer" && Array.isArray(v.data))
  );
}

function binarySize(v) {
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (v instanceof Uint8Array) return v.length;
  return v.data.length;
}

function sanitizeValue(v) {
  if (isBinary(v)) return `[binary, ${formatBytes(binarySize(v))}]`;
  if (Array.isArray(v)) return v.map(sanitizeValue);
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = sanitizeValue(val);
    return out;
  }
  return v;
}

function sanitizeNative(native) {
  const out = {};
  for (const [format, tags] of Object.entries(native || {})) {
    const list = Array.isArray(tags) ? tags : [];
    out[format] = list.map((tag) => ({ ...(tag || {}), value: sanitizeValue(tag?.value) }));
  }
  return out;
}

/* ============================================================
   Gambar cover: verifikasi isi file (bukan dari tag), dan ukuran
   ============================================================ */

// Mengenali format dari byte awal (magic number), sehingga tipe dari tag yang tidak tepat
// tidak dipercaya. Hasil null berarti tidak dikenal dan cover dibuang.
function sniffImage(bytes) {
  if (bytes.length < 12) return null;
  const at = (...sig) => sig.every((b, i) => bytes[i] === b);
  if (at(0xff, 0xd8, 0xff)) return "jpg";
  if (at(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0x47, 0x49, 0x46, 0x38)) return "gif";
  if (at(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return "webp";
  }
  return null;
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return null;
}

function preparePictures(list) {
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const bytes = toBytes(p?.data);
    if (!bytes || !bytes.length || bytes.length > CONFIG.maxCoverBytes) continue;
    const kind = sniffImage(bytes);
    if (!kind) continue;
    out.push({
      blob: new Blob([bytes], { type: IMAGE_TYPES[kind] }),
      ext: kind,
      mime: IMAGE_TYPES[kind],
      declared: clip(p.format || "", 80),
      type: clip(p.type || "", 120),
      description: clip(p.description || "", 500),
      url: null,
      size: null,
    });
  }
  return out;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Gambar tidak dapat dimuat."));
    img.src = url;
  });
}

// Ukuran asli gambar, dihitung sekali lalu disimpan.
function getPictureSize(picture) {
  if (!picture.size) {
    picture.size = loadImage(picture.url)
      .then((img) => ({ w: img.naturalWidth, h: img.naturalHeight }))
      .catch(() => null);
  }
  return picture.size;
}

/* ============================================================
   Latar cover blur: mengikuti lagu yang sedang dipilih
   ============================================================ */

function updateBackground() {
  const cover = selectedTrack()?.pictures[0];
  if (cover) {
    if (bgImage.getAttribute("src") !== cover.url) bgImage.src = cover.url;
    bgCover.classList.add("is-on");
  } else {
    bgCover.classList.remove("is-on");
  }
}

/* ============================================================
   Pembacaan metadata dan antrean upload
   ============================================================ */

function getTitle(meta, file) {
  return meta?.common?.title || file.name.replace(/\.[^.]+$/, "");
}

function makeTrack(file, metadata, error = null, pictures = []) {
  const common = metadata?.common || {};
  const format = metadata?.format || {};
  pictures.forEach((p) => {
    p.url = URL.createObjectURL(p.blob);
  });
  return {
    id: newId(),
    file,
    fileName: clip(file.name, 300),
    fileSize: file.size,
    lastModified: file.lastModified,
    common,
    format,
    native: metadata?.native || {},
    pictures,
    audioUrl: URL.createObjectURL(file),
    error,
    title: clip(getTitle(metadata, file), 300),
    artist: clip(common.artist || common.artists?.join(", ") || "", 300),
    album: clip(common.album || "", 300),
    duration: format.duration,
  };
}

function releaseTrack(t) {
  URL.revokeObjectURL(t.audioUrl);
  t.pictures.forEach((p) => URL.revokeObjectURL(p.url));
}

async function readTrack(file) {
  try {
    if (await isAsfFile(file)) {
      return makeTrack(file, null, "Format WMA/ASF tidak didukung karena celah keamanan pada parser.");
    }
    const metadata = await parseBlob(file, { duration: true, skipCovers: false });
    return makeTrack(file, metadata, null, preparePictures(metadata?.common?.picture));
  } catch (err) {
    console.error("Gagal membaca metadata:", file.name, err);
    return makeTrack(file, null, clip(err?.message || "Parser tidak dapat membaca file ini.", 300));
  }
}

function addFiles(files) {
  queue = queue
    .then(() => processFiles(files))
    .catch((err) => {
      console.error("Proses upload gagal:", err);
      setBusy(false);
      setStatus("Terjadi kesalahan saat memproses file. Lihat Console untuk detail.", "error");
    });
  return queue;
}

async function processFiles(files) {
  let audio = files.filter(isAudio);
  if (!audio.length) {
    setStatus("Tidak ada file audio yang dikenali. Pilih file musik dengan format yang didukung.", "error");
    return;
  }

  let skippedByCount = 0;
  if (audio.length > CONFIG.maxFilesPerBatch) {
    skippedByCount = audio.length - CONFIG.maxFilesPerBatch;
    audio = audio.slice(0, CONFIG.maxFilesPerBatch);
  }
  const tooLarge = audio.filter((f) => f.size > CONFIG.maxFileBytes).length;
  audio = audio.filter((f) => f.size <= CONFIG.maxFileBytes);

  let added = 0;
  let failed = 0;
  let skipped = 0;

  setBusy(true);
  try {
    for (let i = 0; i < audio.length; i++) {
      const file = audio[i];
      setStatus(`Membaca ${i + 1}/${audio.length}: ${file.name}`);
      if (isDuplicate(file)) {
        skipped++;
        continue;
      }
      const track = await readTrack(file);
      state.tracks.push(track);
      if (!state.selectedId) state.selectedId = track.id;
      if (track.error) failed++;
      else added++;
      renderList();
      renderDetails();
    }
  } finally {
    setBusy(false);
    updateButtons();
  }

  const parts = [];
  if (added) parts.push(`${added} file berhasil dibaca`);
  if (failed) parts.push(`${failed} file gagal dibaca atau ditolak`);
  if (skipped) parts.push(`${skipped} file sudah ada di library`);
  if (tooLarge) parts.push(`${tooLarge} file dilewati karena melebihi ${formatBytes(CONFIG.maxFileBytes)}`);
  if (skippedByCount) parts.push(`${skippedByCount} file dilewati karena melebihi ${CONFIG.maxFilesPerBatch} file per upload`);
  const kind = failed || tooLarge || skippedByCount ? "error" : added ? "success" : "";
  setStatus(`${parts.join(", ") || "Tidak ada perubahan"}. File tetap berada di perangkat Anda.`, kind);
}

/* ============================================================
   Render daftar lagu
   ============================================================ */

function selectedTrack() {
  return state.tracks.find((t) => t.id === state.selectedId) || null;
}

function buildTrackItem(track) {
  const active = track.id === state.selectedId;
  const first = track.pictures[0];
  return h(
    "button",
    {
      type: "button",
      class: `track-item${active ? " active" : ""}`,
      "aria-current": active ? "true" : "false",
      onclick: () => {
        state.selectedId = track.id;
        renderList();
        renderDetails();
      },
    },
    h("span", { class: "mini-cover" }, first ? h("img", { src: first.url, alt: "", width: 40, height: 40 }) : "♫"),
    h(
      "span",
      { class: "track-copy" },
      h("strong", { text: track.title }),
      h("small", { text: track.artist || track.fileName }),
      h("em", { text: track.error ? "Metadata gagal dibaca" : track.album || track.fileName })
    ),
    h("span", { class: "track-duration", text: formatTime(track.duration) })
  );
}

function renderList() {
  const list = $("#trackList");
  const query = state.filter;
  const filtered = state.tracks.filter((t) =>
    `${t.title} ${t.artist} ${t.album} ${t.fileName}`.toLowerCase().includes(query)
  );

  $("#emptyState").style.display = state.tracks.length ? "none" : "flex";

  const children = [];
  if (state.tracks.length && !filtered.length) {
    children.push(h("p", { class: "muted small list-empty", text: "Tidak ada lagu yang cocok dengan pencarian ini." }));
  }
  filtered.forEach((track) => children.push(buildTrackItem(track)));
  list.replaceChildren(...nodes(children));

  $("#trackCount").textContent = String(state.tracks.length);
  updateButtons();
}

/* ============================================================
   Render detail lagu
   ============================================================ */

function metadataRows(t) {
  return [
    ["Title", t.common.title], ["Artist", t.common.artist], ["Artists", t.common.artists],
    ["Album", t.common.album], ["Album artist", t.common.albumartist],
    ["Track", formatPosition(t.common.track)], ["Disc", formatPosition(t.common.disk)],
    ["Year", t.common.year], ["Date", t.common.date],
    ["Genre", t.common.genre], ["Composer", t.common.composer], ["Performer", t.common.performer],
    ["Label", t.common.label], ["Publisher", t.common.publisher], ["Copyright", t.common.copyright],
    ["Lyrics", t.common.lyrics], ["Comment", t.common.comment], ["ISRC", t.common.isrc],
    ["BPM", t.common.bpm], ["Key", t.common.key], ["Encoded by", t.common.encodedby],
    ["Encoder", t.format.encoder], ["Container", t.format.container], ["Codec", t.format.codec],
    ["Lossless", t.format.lossless], ["Duration", formatTime(t.format.duration)],
    ["Bitrate", t.format.bitrate ? `${Math.round(t.format.bitrate / 1000)} kbps` : null],
    ["Sample rate", t.format.sampleRate ? `${t.format.sampleRate} Hz` : null],
    ["Channels", t.format.numberOfChannels], ["Bits per sample", t.format.bitsPerSample],
    ["MPEG profile", t.format.codecProfile], ["File name", t.fileName],
    ["File size", formatBytes(t.fileSize)], ["MIME type", t.file.type || EMPTY],
  ];
}

function isFilled(v) {
  if (v === undefined || v === null || v === "") return false;
  if (Array.isArray(v) && !v.length) return false;
  return true;
}

function sectionTitle(title, note) {
  return h("div", { class: "section-title" }, h("h3", { text: title }), h("span", { text: note }));
}

function buildMetadataTable(t) {
  const rows = metadataRows(t);
  const filled = rows.filter(([, v]) => isFilled(v)).length;
  return [
    sectionTitle("Metadata", `${filled} fields`),
    h(
      "div",
      { class: "metadata-table" },
      rows.map(([key, value]) =>
        h("div", { class: "meta-row" }, h("span", { text: key }), h("strong", { text: clip(formatTagValue(value)) }))
      )
    ),
  ];
}

function buildArtwork(track) {
  if (!track.pictures.length) {
    return [
      sectionTitle("Embedded artwork", "0 image(s)"),
      h("p", { class: "muted small", text: "Tidak ditemukan gambar cover tertanam pada file ini." }),
    ];
  }

  const cards = track.pictures.map((p, i) => {
    const info = h("small", { text: "Membaca ukuran..." });
    getPictureSize(p).then((size) => {
      info.textContent = size ? `${size.w} × ${size.h} px` : "Ukuran tidak terbaca";
    });

    return h(
      "div",
      { class: "artwork-card" },
      h("img", { src: p.url, alt: `Artwork ${i + 1} dari ${track.title}` }),
      h(
        "div",
        null,
        h("strong", { text: `Artwork ${i + 1}` }),
        h("small", { text: `${p.ext.toUpperCase()} · ${p.type || "Tipe tidak diketahui"}` }),
        info,
        h(
          "div",
          { class: "action-row" },
          h(
            "button",
            { class: "text-button", type: "button", onclick: (e) => downloadCover(track, i, e.currentTarget) },
            "Download original"
          )
        )
      )
    );
  });

  return [sectionTitle("Embedded artwork", `${track.pictures.length} image(s)`), h("div", { class: "artwork-grid" }, cards)];
}

function buildNativeTags(native) {
  const groups = Object.entries(sanitizeNative(native));
  return [
    sectionTitle("Native tags", "Tag mentah dari parser"),
    groups.length
      ? h(
          "div",
          { class: "native-tags" },
          groups.map(([format, tags]) =>
            h(
              "details",
              { open: true },
              h("summary", null, format, " ", h("span", { text: `${tags.length} tags` })),
              h(
                "div",
                { class: "native-list" },
                tags.map((tag) =>
                  h(
                    "div",
                    { class: "meta-row" },
                    h("span", { text: clip(tag.id || tag.type || "Tag", 120) }),
                    h("strong", { text: clip(formatTagValue(tag.value)) })
                  )
                )
              )
            )
          )
        )
      : h("p", { class: "muted small", text: "Tidak ada native tag yang dilaporkan parser." }),
  ];
}

function renderDetails() {
  const panel = $("#detailPanel");
  const t = selectedTrack();
  updateBackground();

  if (!t) {
    panel.replaceChildren(
      h(
        "div",
        { class: "detail-placeholder" },
        h("div", { class: "empty-note", "aria-hidden": "true", text: "♪" }),
        h("strong", { text: "Pilih sebuah lagu" }),
        h("span", { text: "Detail metadata dan cover akan muncul di sini." })
      )
    );
    return;
  }

  const cover = t.pictures[0];

  panel.replaceChildren(
    ...nodes(
      h(
        "div",
        { class: "detail-head" },
        h(
          "div",
          { class: "cover-large" },
          cover ? h("img", { src: cover.url, alt: `Cover ${t.title}` }) : h("span", { "aria-hidden": "true", text: "♫" })
        ),
        h(
          "div",
          { class: "track-heading" },
          h("div", { class: "eyebrow", text: "NOW INSPECTING" }),
          h("h2", { text: t.title }),
          h("p", { class: "detail-artist", text: t.artist || "Artis tidak diketahui" }),
          h("span", { class: "file-chip", text: `${formatBytes(t.fileSize)} · ${formatTime(t.duration)}` })
        )
      ),
      t.error ? h("div", { class: "warning", role: "alert", text: t.error }) : null,
      h(
        "div",
        { class: "action-row" },
        h(
          "button",
          { class: "btn btn-primary", type: "button", disabled: !cover, onclick: (e) => downloadCover(t, 0, e.currentTarget) },
          "Download cover original"
        ),
        h(
          "button",
          {
            class: "btn btn-outline",
            type: "button",
            onclick: () =>
              downloadText(`${slug(t.title)}-metadata.json`, JSON.stringify(exportableTrack(t), null, 2), "application/json;charset=utf-8"),
          },
          "Export JSON"
        ),
        h("button", { class: "btn btn-outline", type: "button", onclick: () => copyTrackMetadata(t) }, "Copy metadata")
      ),
      h("audio", { class: "audio-player", controls: true, preload: "metadata", src: t.audioUrl }),
      buildMetadataTable(t),
      buildArtwork(t),
      buildNativeTags(t.native)
    )
  );
}

async function copyTrackMetadata(t) {
  try {
    await navigator.clipboard.writeText(JSON.stringify(exportableTrack(t), null, 2));
    setStatus("Metadata disalin ke clipboard.", "success");
  } catch (err) {
    console.error("Gagal menyalin:", err);
    setStatus("Gagal menyalin. Browser tidak mengizinkan akses clipboard di halaman ini.", "error");
  }
}

/* ============================================================
   Unduhan (cover original dan ekspor)
   ============================================================ */

function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function downloadText(name, text, type) {
  downloadBlob(name, new Blob([text], { type }));
}

// Mengunduh byte asli cover dari file, dengan ekstensi yang ditentukan dari isinya.
function downloadCover(track, index, button = null) {
  const picture = track.pictures[index];
  if (!picture) return;
  downloadBlob(`${slug(track.title)}-cover-${index + 1}.${picture.ext}`, picture.blob);
  setStatus("Cover original diunduh.", "success");
  if (button) button.blur();
}

async function downloadAllCovers() {
  const withCovers = state.tracks.filter((t) => t.pictures.length);
  if (!withCovers.length) {
    setStatus("Tidak ada cover yang bisa diunduh.", "error");
    return;
  }
  // Browser tidak punya penulis ZIP bawaan, jadi setiap gambar diunduh satu per satu.
  for (const t of withCovers) {
    for (let i = 0; i < t.pictures.length; i++) {
      downloadCover(t, i);
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
  }
  const total = withCovers.reduce((n, t) => n + t.pictures.length, 0);
  setStatus(`${total} cover original dikirim ke unduhan browser.`, "success");
}

function exportableTrack(t) {
  return {
    file: { name: t.fileName, size: t.fileSize, type: t.file.type, lastModified: t.lastModified },
    common: sanitizeValue(t.common),
    format: sanitizeValue(t.format),
    native: sanitizeNative(t.native),
    artwork: t.pictures.map((p, i) => ({
      fileName: `${slug(t.title)}-cover-${i + 1}.${p.ext}`,
      mime: p.mime,
      description: p.description,
      type: p.type,
    })),
    parserError: t.error,
  };
}

// Sel CSV dilindungi dari CSV injection: teks yang diawali = + - @ diberi apostrof.
function csvCell(value) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(tracks) {
  const headers = [
    "fileName", "title", "artist", "album", "albumartist", "year", "date", "genre",
    "track", "disc", "duration", "codec", "bitrate", "sampleRate", "channels", "fileSize", "coverCount",
  ];
  const rows = tracks.map((t) => [
    t.fileName,
    t.common.title,
    t.common.artist,
    t.common.album,
    t.common.albumartist,
    t.common.year,
    t.common.date,
    (t.common.genre || []).join("; "),
    t.common.track?.no,
    t.common.disk?.no,
    t.format.duration,
    t.format.codec,
    t.format.bitrate,
    t.format.sampleRate,
    t.format.numberOfChannels,
    t.fileSize,
    t.pictures.length,
  ]);
  return [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

/* ============================================================
   Status tombol dan pembersihan library
   ============================================================ */

function updateButtons() {
  const has = state.tracks.length > 0;
  $("#exportAllJson").disabled = !has;
  $("#exportAllCsv").disabled = !has;
  $("#downloadAllCovers").disabled = !state.tracks.some((t) => t.pictures.length);
}

function clearAll() {
  if (state.busy) {
    setStatus("Tunggu proses membaca file selesai sebelum membersihkan library.", "error");
    return;
  }
  state.tracks.forEach(releaseTrack);
  state.tracks = [];
  state.selectedId = null;
  state.filter = "";
  $("#search").value = "";
  bgImage.removeAttribute("src");
  renderList();
  renderDetails();
  setStatus("Library dibersihkan.");
}

renderList();
renderDetails();
updateButtons();