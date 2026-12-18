// Open/close state of the export wizard.
import { create } from 'zustand'
import type { ExportFormat } from './core'

interface WizardState {
  open: boolean
  /** Format to preselect when opened from FILE › Export › <format>. */
  preset: ExportFormat | null
  /** Playlist clip to render on its own (clip menu › Export clip...); null = song / pattern. */
  clipId: string | null
  /** Bumped on every open so the dialog re-initialises. */
  session: number
}

export const useExportWizard = create<WizardState>(() => ({ open: false, preset: null, clipId: null, session: 0 }))

export function closeExportWizard(): void {
  useExportWizard.setState({ open: false })
}
