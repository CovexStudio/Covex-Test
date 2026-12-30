import { tools } from '../tools.js'
import { OpcodeGuide, ProgramGuide } from './Rules.jsx'
import { testOutputTool } from './testOutputs.js'

// Import this list only from the hosted test workspace and its catalog.
export const hostedTools = Object.freeze([...tools, testOutputTool])

export const hostedGuides = Object.freeze({script: OpcodeGuide, journal: ProgramGuide, replay: ProgramGuide})
