import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const pilotClassPath = process.env.VERCEL_ENV === 'preview' && process.env.LEARNING_PILOT_STUDENT_ID
  && process.env.LEARNING_PILOT_FILE_ID && process.env.LEARNING_PILOT_CLASS_PATH

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  ...(pilotClassPath && { define: {
    'import.meta.env.VITE_LEARNING_FOLLOWUP': '"true"',
    'import.meta.env.VITE_LEARNING_PILOT_ASSIGNMENTS': '"true"',
    'import.meta.env.VITE_LEARNING_MIGRATION_CLASS_PATH': JSON.stringify(pilotClassPath),
  } }),
})
