// What the player reads when the server refuses a name (the code NAME_NOT_ALLOWED): the nickname
// from the profile-name function, and the club name, the initials or the stadium from the trigger
// on profiles, which names the field after a colon ("name-not-allowed:stadium").
import { L } from './i18n'
import { NAME_NOT_ALLOWED } from './nameFilter'

export function isNameNotAllowedError(error: string | null | undefined): boolean {
  return !!error && error.includes(NAME_NOT_ALLOWED)
}

export function nameNotAllowedMessage(error?: string | null): string {
  if (error?.includes(`${NAME_NOT_ALLOWED}:initials`)) {
    return L('Escolha outras iniciais.', 'Choose other initials.', 'Elige otras iniciales.')
  }
  if (error?.includes(`${NAME_NOT_ALLOWED}:stadium`)) {
    return L('Escolha outro nome para o estádio.', 'Choose another name for the stadium.', 'Elige otro nombre para el estadio.')
  }
  if (error?.includes(`${NAME_NOT_ALLOWED}:clubName`)) {
    return L('Escolha outro nome para o clube.', 'Choose another name for the club.', 'Elige otro nombre para el club.')
  }
  return L('Escolha outro nome.', 'Choose another name.', 'Elige otro nombre.')
}
