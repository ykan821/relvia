<script setup lang="ts">
/**
 * Appearance settings in two groups: style (one theme menu for
 * light/dark/system and the named packs) and typography (scale,
 * fonts, data size); language sits between the groups. Writes through
 * the appearance composables; reads no props — the settings shell
 * owns layout, this owns the form.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import UiButton from '@/components/ui/UiButton.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import UiSlider from '@/components/ui/UiSlider.vue'
import { setLocale } from '@/lib/i18n'
import {
  fontAvailable,
  useDensity,
  useRadiusMode,
  useUiScale,
  useFontPrefs,
  setThemeChoice,
  themeChoice,
  type Density,
  type RadiusMode,
  type ThemeChoice,
  type UiScale,
} from '@/lib/appearance'

const { t, locale } = useI18n()
const { scale, scaleRange, setScale } = useUiScale()
const { fontPrefs, fontSteps, setFontPrefs } = useFontPrefs()
const { radiusMode, setRadiusMode } = useRadiusMode()
const { density, setDensity } = useDensity()

const radiusOptions: { value: RadiusMode; labelKey: string }[] = [
  { value: 'standard', labelKey: 'settings.radiusStandard' },
  { value: 'compact', labelKey: 'settings.radiusCompact' },
]
const densityOptions: { value: Density; labelKey: string }[] = [
  { value: 'compact', labelKey: 'settings.densityCompact' },
  { value: 'standard', labelKey: 'settings.densityStandard' },
  { value: 'comfortable', labelKey: 'settings.densityComfortable' },
]

// Scale is a pick, not a drag: a menu commits once per choice, so the
// form never zooms under the pointer mid-adjust.
const scaleOptions = scaleRange.values.map((value: number) => ({
  value: String(value),
  label: `${value}%`,
}))
const scalePick = computed({
  get: () => String(scale.value),
  set: (value: string) => setScale(value as UiScale),
})
const fontPick = computed({
  get: () => fontPrefs.value.dataFontSize,
  set: (value: number) => setFontPrefs({ dataFontSize: value }),
})

// Offered typefaces are filtered by what the machine really has; a picked
// typeface that later disappears degrades to the fallback in the stack.
// The first entry is the default (value '' — no override), named by
// the typeface the stack actually resolves to on this machine.
const monoDefault = ['SF Mono', 'Fira Code', 'JetBrains Mono', 'Consolas'].find(fontAvailable) ?? ''
const sansDefault = fontAvailable('Segoe UI') ? 'Segoe UI' : ''
const monoFaces = ['Consolas', 'Cascadia Mono', 'JetBrains Mono', 'Courier New'].filter(fontAvailable)
const sansFaces = ['Segoe UI', 'Microsoft YaHei', 'Noto Sans SC'].filter(fontAvailable)

const monoOption = computed(() => [
  { value: '', label: `${monoDefault}${t('settings.fontDefaultSuffix')}` },
  ...monoFaces.filter((face) => face !== monoDefault).map((face) => ({ value: face, label: face })),
])
const sansOption = computed(() => [
  { value: '', label: `${sansDefault}${t('settings.fontDefaultSuffix')}` },
  ...sansFaces.filter((face) => face !== sansDefault).map((face) => ({ value: face, label: face })),
])
const monoPick = computed({
  get: () => fontPrefs.value.mono,
  set: (value: string) => setFontPrefs({ mono: value }),
})
const sansPick = computed({
  get: () => fontPrefs.value.sans,
  set: (value: string) => setFontPrefs({ sans: value }),
})

/** One theme menu — the IDEA model: the light/dark/system picks and
 *  the named packs are one flat list of looks, driven by the shared
 *  choice API (the menubar submenu switches through the same door). */
// Locale-reactive: the labels rebuild when the language flips (a
// plain array would keep the first language's words).
const themeOptions = computed<{ value: ThemeChoice; label: string }[]>(() => [
  { value: 'system', label: t('settings.themeSystem') },
  { value: 'light', label: t('settings.themeLight') },
  { value: 'dark', label: t('settings.themeDark') },
  { value: 'monokai', label: 'Monokai' },
  { value: 'oneDark', label: 'One Dark' },
  { value: 'dracula', label: 'Dracula' },
  { value: 'solarizedLight', label: t('settings.packSolarizedLight') },
  { value: 'solarizedDark', label: t('settings.packSolarizedDark') },
])
const themePick = computed<ThemeChoice>({
  get: () => themeChoice.value,
  set: (choice) => setThemeChoice(choice),
})
</script>

<template>
  <div class="max-w-md space-y-5">
    <p class="text-xs font-medium text-foreground">{{ t('settings.styleSection') }}</p>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.theme') }}</p>
      <UiSelect v-model="themePick" :options="themeOptions" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.radius') }}</p>
      <div class="flex gap-1">
        <UiButton
          v-for="option in radiusOptions"
          :key="option.value"
          size="sm"
          :variant="radiusMode === option.value ? 'primary' : 'default'"
          @click="setRadiusMode(option.value)"
        >
          {{ t(option.labelKey) }}
        </UiButton>
      </div>
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.density') }}</p>
      <div class="flex gap-1">
        <UiButton
          v-for="option in densityOptions"
          :key="option.value"
          size="sm"
          :variant="density === option.value ? 'primary' : 'default'"
          @click="setDensity(option.value)"
        >
          {{ t(option.labelKey) }}
        </UiButton>
      </div>
    </div>
    <!-- language shares the border the typography heading owns — the
         row reads as style's last, the line still splits the groups -->
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.language') }}</p>
      <div class="flex gap-1">
        <UiButton size="sm" :variant="locale === 'zh' ? 'primary' : 'default'" @click="setLocale('zh')">
          中文
        </UiButton>
        <UiButton size="sm" :variant="locale === 'en' ? 'primary' : 'default'" @click="setLocale('en')">
          English
        </UiButton>
      </div>
    </div>
    <p class="border-t border-border pt-4 text-xs font-medium text-foreground">
      {{ t('settings.typographySection') }}
    </p>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.scale') }}</p>
      <UiSelect v-model="scalePick" :options="scaleOptions" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.fontMono') }}</p>
      <UiSelect v-model="monoPick" :options="monoOption" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.fontSans') }}</p>
      <UiSelect v-model="sansPick" :options="sansOption" compact class="w-44" />
    </div>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-muted-foreground">{{ t('settings.dataFontSize') }}</p>
      <div class="flex items-center gap-3">
        <UiSlider
          v-model="fontPick"
          :min="fontSteps[0]"
          :max="fontSteps[fontSteps.length - 1]"
          class="w-40"
        />
        <span class="w-10 text-right font-mono text-2xs text-muted-foreground">
          {{ fontPrefs.dataFontSize }}px
        </span>
      </div>
    </div>
  </div>
</template>
