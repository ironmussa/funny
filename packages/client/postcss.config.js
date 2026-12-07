import tailwindcss from '@tailwindcss/postcss';

import groupSelectors from './postcss-group-selectors.js';

export default {
  // After Tailwind: it rewrites the selectors Tailwind has generated.
  plugins: [tailwindcss(), groupSelectors()],
};
