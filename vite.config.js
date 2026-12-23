import { defineConfig } from "vite";

export default defineConfig({
  // Harus sama dengan nama repo GitHub, agar aset dimuat benar di GitHub Pages.
  base: "/metadalab/",
  define: {
    // Beberapa dependensi mengacu ke `global` dari Node.js. Di browser, ini dipetakan ke globalThis.
    global: "globalThis",
  },
});