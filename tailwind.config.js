/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          "Inter Variable",
          "Inter",
          "Segoe UI Variable Display",
          "Segoe UI",
          "system-ui",
          "sans-serif",
        ],
      },
      colors: {
        ink: {
          950: "#08080c",
          900: "#0c0c12",
          800: "#121218",
        },
        accent: "#ff375f",
      },
      boxShadow: {
        dock: "0 24px 60px -20px rgba(0,0,0,0.85), 0 2px 0 0 rgba(255,255,255,0.06) inset",
        card: "0 20px 50px -24px rgba(0,0,0,0.9)",
      },
      transitionTimingFunction: {
        apple: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
    },
  },
  plugins: [],
};
