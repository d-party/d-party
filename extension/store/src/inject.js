// render.mjs が渡すロゴ（extension/src/components/logo-data.ts）と、Storybook から撮った素材を差し込む。
for (const img of document.querySelectorAll("img[data-logo]")) {
  img.src = window.__LOGO__;
}
for (const img of document.querySelectorAll("img[data-raw]")) {
  img.src = window.__RAW__[img.dataset.raw];
}
