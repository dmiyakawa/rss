<script setup lang="ts">
// キー一覧(R5)。今の割り当てを出す
import { ACTIONS, displayKey, type Keymap } from '../keys'

defineProps<{ keymap: Keymap }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <div class="dialog" role="dialog" aria-label="キーの一覧">
      <h2>キーの一覧</h2>
      <table>
        <tbody>
          <tr v-for="a in ACTIONS" :key="a.name">
            <td>
              <kbd v-for="k in keymap[a.name]" :key="k" style="margin-right: 4px">{{ displayKey(k) }}</kbd>
              <span class="muted" v-if="keymap[a.name].length === 0">(なし)</span>
            </td>
            <td>{{ a.label }}</td>
          </tr>
        </tbody>
      </table>
      <p class="muted">割り当ては<a href="#/settings" @click="emit('close')">設定</a>で変えられます。<kbd>Esc</kbd> で閉じます。</p>
    </div>
  </div>
</template>
