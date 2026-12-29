import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  publicDir: false,
  envDir: false,
  envPrefix: [],
  test: {
    include: ['test-app/**/*.test.{js,jsx}'],
    environment: 'node',
    maxWorkers: 1,
    passWithNoTests: false,
  },
})
