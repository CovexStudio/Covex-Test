import { tools } from '../tools.js'
import { testOutputTool } from './testOutputs.js'

// Import this list only from the hosted test workspace and its catalog.
export const hostedTools = Object.freeze([...tools, testOutputTool])
