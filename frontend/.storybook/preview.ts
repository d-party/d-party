import type { Preview } from "@storybook/nextjs-vite";

import { FONT_VARIABLES } from "../src/lib/fonts";

import "../src/app/globals.css";

// サイトと同じ書体にする（`app/layout.tsx` が <html> に付ける、書体の CSS 変数の class）。
document.documentElement.classList.add(...FONT_VARIABLES.split(" "));

const preview: Preview = {
  parameters: {
    controls: {
      matchers: { color: /(background|color)$/i, date: /Date$/i },
    },
  },
};

export default preview;
