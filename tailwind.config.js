/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Vazirmatn Variable"', 'Vazirmatn', 'system-ui', '-apple-system', 'sans-serif'],
      },
      colors: {
        cinema: {
          950: '#070a12',
          900: '#0d121f',
          850: '#131a2b',
          800: '#1a2338',
          700: '#26324d',
        },
        brand: {
          400: '#fbbf24',
          500: '#f59e0b',
          600: '#d97706',
        },
      },
    },
  },
  plugins: [],
};
