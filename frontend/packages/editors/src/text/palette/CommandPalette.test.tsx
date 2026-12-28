import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CommandPalette, { type PaletteItem } from './CommandPalette'

const item = (id: string, label: string): PaletteItem => ({ id, label, run: vi.fn() })

afterEach(() => vi.useRealTimers())

describe('CommandPalette', () => {
  it('ranks a given list as you type', () => {
    render(<CommandPalette open onOpenChange={() => {}} title="t" placeholder="Find" empty="None" items={[item('1', 'Bold'), item('2', 'Italic')]} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'ita' } })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Italic'])
  })

  it('asks `search` after a pause in typing, and shows the answer for the latest query', async () => {
    vi.useFakeTimers()
    const search = vi.fn((query: string) => Promise.resolve(query ? [item('p', 'Plan.md'), item('q', 'Photos')] : []))
    render(<CommandPalette open onOpenChange={() => {}} title="t" placeholder="Find" empty="None" loadingLabel="Loading" search={search} />)
    expect(screen.getByText('Loading')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'p' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'pl' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(search).toHaveBeenCalledTimes(1)
    expect(search).toHaveBeenLastCalledWith('pl')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Plan.md'])
  })
})
