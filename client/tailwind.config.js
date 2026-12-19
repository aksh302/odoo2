/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#eef7f3",
          100: "#d4ede2",
          500: "#1c6b4e",
          600: "#15543d",
          700: "#0f3d2e",
          800: "#0a2a20",
        },
        harvest: {
          50: "#fff8eb",
          100: "#feebc8",
          500: "#d9890b",
          600: "#b86e06",
          700: "#925405",
        },
      },
      fontFamily: {
        display: ['"Fraunces"', "Georgia", "serif"],
        sans: ['"Plus Jakarta Sans"', "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};
