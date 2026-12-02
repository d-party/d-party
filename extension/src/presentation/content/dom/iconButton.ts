/**
 * Icon buttons injected into dアニメストア and DMM TV pages, with one shared tooltip
 * (styles: `dparty-*` in `public/css/style.css`).
 *
 * A <button>, not an <a>: the page styles `.itemModule .list a` (underline,
 * `position`, click handlers) with rules that outrank ours.
 */
export function iconButton(opts: {
  icon: string;
  className: string;
  tooltip: string;
  onClick: () => void;
}): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = opts.className;
  button.setAttribute("aria-label", opts.tooltip);

  // Capture phase, so the page's own handlers never see the click.
  button.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      event.stopPropagation();
      hideTooltip();
      opts.onClick();
    },
    true,
  );

  button.addEventListener("mouseenter", () =>
    showTooltip(button, opts.tooltip),
  );
  button.addEventListener("mouseleave", hideTooltip);
  button.addEventListener("focus", () => showTooltip(button, opts.tooltip));
  button.addEventListener("blur", hideTooltip);

  // Inner span keeps material-icons' font sizing off the button box.
  const glyph = document.createElement("span");
  glyph.className = "material-icons";
  glyph.setAttribute("aria-hidden", "true");
  glyph.textContent = opts.icon;
  button.appendChild(glyph);

  return button;
}

/**
 * One tooltip on document.body for every button. Inside the carousel it would be
 * clipped by overflow:hidden, and the wrapper's transform traps position:fixed.
 */
let tooltipEl: HTMLDivElement | null = null;

export function showTooltip(target: HTMLElement, text: string): void {
  if (!tooltipEl) {
    tooltipEl = document.createElement("div");
    tooltipEl.className = "dparty-tooltip";
    document.body.appendChild(tooltipEl);
  }
  tooltipEl.textContent = text;
  const rect = target.getBoundingClientRect();
  tooltipEl.style.left = `${rect.left + rect.width / 2}px`;
  tooltipEl.style.top = `${rect.top}px`;
  tooltipEl.classList.add("dparty-tooltip--visible");
}

export function hideTooltip(): void {
  tooltipEl?.classList.remove("dparty-tooltip--visible");
}
