import { genericCompetitionText } from './competitionBranding'
import { registerDisplayTextTransform } from './i18n'
import { isNativeExperience } from './native'

// Initialize before UI modules evaluate their display strings.
if (isNativeExperience()) registerDisplayTextTransform(genericCompetitionText)
