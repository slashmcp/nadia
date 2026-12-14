/**
 * Selectable characters (faces) and voices for a person's Nadia.
 * Shared by the settings panel (which renders the choices) and the profile
 * API route (which validates against them). Add new options here and both
 * sides pick them up.
 */

export interface FaceOption {
  id: string
  name: string
  description: string
}

export interface VoiceOption {
  id: string
  name: string
  description: string
}

export const FACE_OPTIONS: FaceOption[] = [
  {
    id: '14c60d62-6ebf-424d-b626-1f4f91c33b04', // Anna
    name: 'Anna',
    description: 'The original Nadia — live via Simli.',
  },
]

export const VOICE_OPTIONS: VoiceOption[] = [
  {
    id: 'XrExE9yKIg1WjnnlVkGX', // Matilda
    name: 'Matilda',
    description: 'ElevenLabs — warm and unhurried.',
  },
  {
    id: 'kokoro:af_heart',
    name: 'Kokoro Heart',
    description: 'Kokoro af_heart — light and bright, runs locally. The free default.',
  },
]

export const FACE_IDS = FACE_OPTIONS.map((option) => option.id)
export const VOICE_IDS = VOICE_OPTIONS.map((option) => option.id)
