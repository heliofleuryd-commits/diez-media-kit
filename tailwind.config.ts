import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        brand: '#00E5FF',
        dark: '#09090B',
        card: '#18181B',
        border: '#27272A',
        // Studio (behind the login)
        ink: '#17132a', dim: '#655f7a', line: '#e4e0f0', soft: '#f1eefc', accent: '#6d28d9',
      },
      fontFamily: {
        montserrat: ['var(--font-montserrat)', 'sans-serif'],
      },
    },
  },
  plugins: [],
};

export default config;
