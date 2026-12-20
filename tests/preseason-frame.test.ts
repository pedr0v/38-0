import {expect,it} from 'vitest'
import {multiplayerFrameClass,multiplayerFrameLabel,multiplayerMedalDescription,multiplayerMedalIcon,multiplayerPlayerFrameKey} from '../src/multiplayerMedals'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import {setLang} from '../src/i18n'

it('exposes the pre-season champion as a permanent art frame',()=>{
 setLang('pt')
 const key='preseason_champion'
 expect(multiplayerPlayerFrameKey({is_member:false,is_patron:false,equipped_frame_key:key})).toBe(key)
 expect(multiplayerFrameClass(key)).toBe('is-art-frame is-preseason-champion-frame')
 expect(multiplayerFrameLabel(key)).toBe('Campeão da Pré-temporada')
 expect(multiplayerMedalIcon(key)).toBe('PT')
 expect(multiplayerMedalDescription(key)).toContain('pré-temporada')
 expect(multiplayerMedalDescription(key)).not.toContain('temporada que abriu')
 expect(multiplayerFrameClass('weekend_002_champion')).toContain('is-art-frame')
})

it('animates the pre-season frame for members and Patrons only',()=>{
 expect(playerFrameClasses('preseason_champion',{isMember:true})).toContain('is-member-tuned')
 expect(playerFrameClasses('preseason_champion',{isMember:false,isPatron:true})).toContain('is-member-tuned')
 expect(playerFrameClasses('preseason_champion',{isMember:false,isPatron:false})).not.toContain('is-member-tuned')
})
