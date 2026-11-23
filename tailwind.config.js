/** @type {import('tailwindcss').Config} */
export default {
  content: ['./src/renderer/index.html', './src/renderer/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'sans-serif']
      },
      colors: {
        ink: '#f3f5f7',
        muted: '#9099a8',
        panel: '#151a21',
        canvas: '#0d1117',
        accent: '#a3e635'
      }
    }
  },
  plugins: []
}
