import json
import math
import re
import socket
import subprocess
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
with socket.socket() as probe:
    probe.bind(('127.0.0.1', 0))
    PORT = probe.getsockname()[1]
URL = f'http://127.0.0.1:{PORT}/index.html'

server = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT), '--bind', '127.0.0.1'], cwd=ROOT / 'docs' / 'app',
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
errors = []
WATCH_NOTE = '''(note) => { window.noteSeen = []; new MutationObserver(() => noteSeen.push(note.textContent)).observe(note, { childList: true, characterData: true, subtree: true }); }'''
REREAD = 'noteSeen.includes("") && noteSeen.at(-1) !== ""'


MISALIGNED_JOINT_FIELDS = '''[...document.querySelectorAll("details.joint[open] .joint-body :is(.trio, .duo)")]
    .map((row) => [...row.querySelectorAll("input, select")].map((control) => [control.dataset.jf, Math.round(control.getBoundingClientRect().top)]))
    .filter((row) => new Set(row.map(([, top]) => top)).size > 1)'''


def laid_out_box(locator):
    for _ in range(20):
        locator.wait_for()
        box = locator.bounding_box()
        if box:
            return box
    raise AssertionError(f'{locator} is redrawn every time it is measured')


CORNERS_OUTSIDE = '''(() => {
    const path = document.querySelector("#corner-shape path"), toShape = path.getScreenCTM().inverse();
    return [...document.querySelectorAll("#corner-pick input")].filter((box) => {
        const r = box.getBoundingClientRect();
        return ![[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]]
            .every(([x, y]) => path.isPointInFill(new DOMPoint(x, y).matrixTransform(toShape)));
    }).map((box) => box.name);
})()'''
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--enable-unsafe-swiftshader'])
        for width, height in [(1280, 900), (360, 800)]:
            page = browser.new_page(locale='en-GB', viewport={'width': width, 'height': height})
            page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(URL)
            expect(page.locator('#parts li')).to_have_count(7)
            expect(page.locator('#totals')).to_contain_text('7 boards')
            expect(page.locator('#overall')).to_contain_text('800 wide × 1000 high × 250 deep')
            page.wait_for_timeout(600)
            page.screenshot(path=str(HERE / f'start-{width}.png'), full_page=True)
            assert page.evaluate('document.documentElement.scrollWidth') <= width, 'horizontal scroll'

            if width == 360:
                page.click('.tabs [data-tab=cut]')
                expect(page.locator('#totals')).to_be_visible()
                expect(page.locator('#parts')).to_be_hidden()
                page.click('#menu-toggle')
                expect(page.locator('#save-file')).to_be_visible()
                page.screenshot(path=str(HERE / 'menu-360.png'))
                page.click('#starter')
                expect(page.locator('#save-file')).to_be_hidden()
                expect(page.locator('.add-bar')).to_be_hidden()
                page.click('.tabs [data-tab=parts]')
                page.click('#add-phone')
                expect(page.locator('#editor')).to_be_visible()
                expect(page.locator('#view-sel')).to_contain_text('Board')
                page.wait_for_timeout(400)
                page.screenshot(path=str(HERE / 'edit-360.png'), full_page=True)

            if width == 1280:
                for name in ['front', 'side', 'top', 'iso']:
                    page.click(f'.view-tools [data-view={name}]')
                    page.wait_for_timeout(250)
                    if name == 'front':
                        page.screenshot(path=str(HERE / 'front-1280.png'))
                expect(page.locator('.view-tools [data-view=iso]')).to_have_attribute('aria-pressed', 'true')
                box = laid_out_box(page.locator('#viewport canvas'))
                page.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
                expect(page.locator('#editor')).to_be_visible()
                expect(page.locator('#view-sel')).to_be_visible()
                expect(page.locator('.row.sel .row-acts button')).to_have_count(3)
                picked = page.evaluate('woodworkingPlanner.project.parts.find(p => document.getElementById("part-" + p.id).querySelector("[aria-pressed=true]"))?.name')
                assert picked, 'clicking the 3D view did not select a board'

                page.locator('#parts li').nth(4).locator('.row-main').click()
                page.fill('#editor [name=y]', '10')
                expect(page.locator('#parts li').nth(4)).to_contain_text('Overlaps')
                page.keyboard.press('Escape')
                page.keyboard.press('Control+z')
                expect(page.locator('.warn')).to_have_count(0)

                page.click('#add')
                expect(page.locator('#parts li')).to_have_count(8)
                page.fill('#editor [name=length]', '-3')
                expect(page.locator('#editor [name=length]')).to_have_attribute('aria-invalid', 'true')
                page.click('#duplicate')
                expect(page.locator('#parts li')).to_have_count(9)
                page.wait_for_timeout(400)
                page.screenshot(path=str(HERE / 'edited-1280.png'))

                page.reload()
                expect(page.locator('#parts li')).to_have_count(9)
                page.locator('#parts li').last.locator('.row-main').click()
                page.click('#delete')
                expect(page.locator('#parts li')).to_have_count(8)
                with page.expect_download() as download:
                    page.click('#save-file')
                assert download.value.suggested_filename == 'small-bookshelf.woodplan.json'
                saved = HERE / 'saved.json'
                download.value.save_as(saved)
                page.click('#new-project')
                expect(page.locator('#parts li')).to_have_count(0)
                page.set_input_files('#file-input', str(saved))
                expect(page.locator('#parts li')).to_have_count(8)
                saved.unlink()
                bad = HERE / 'bad.json'
                bad.write_text('{"format":"nope"}')
                page.set_input_files('#file-input', str(bad))
                expect(page.locator('#file-error')).to_contain_text('not a Woodworking planner project')
                bad.unlink()
            page.close()

        page = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        expect(page.locator('#parts li')).to_have_count(7)
        part = lambda: page.evaluate('(() => { const p = woodworkingPlanner.project.parts[0]; return { x: p.x, y: p.y, z: p.z } })()')
        box = laid_out_box(page.locator('#viewport canvas'))
        cx, cy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        page.mouse.click(cx, cy)
        expect(page.locator('.row.sel .nm')).to_have_text('Back panel')
        start = part()
        label = lambda: page.get_attribute('#viewport canvas', 'aria-label')
        resting = label()

        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 160, cy + 10, steps=10)
        assert label() == resting, 'the 3D view label was rewritten mid-drag'
        page.mouse.up()
        assert label() != resting, f'the 3D view label did not catch up when the drag ended: {label()}'
        moved = part()
        assert moved['x'] > start['x'] + 50 and moved['y'] == start['y'], f'drag did not move along the floor: {moved}'
        assert moved['x'] % 10 == 0 or moved['x'] in (18, 800), f'drag did not snap: {moved}'
        expect(page.locator('#editor [name=x]')).to_have_value(str(int(moved['x'])) if moved['x'] == int(moved['x']) else str(moved['x']))

        page.keyboard.down('Shift')
        page.mouse.move(cx + 270, cy)
        page.mouse.down()
        page.mouse.move(cx + 270, cy - 100, steps=10)
        page.mouse.up()
        page.keyboard.up('Shift')
        lifted = part()
        assert lifted['y'] > 50 and lifted['x'] == moved['x'], f'Shift-drag did not lift the board: {lifted}'

        page.keyboard.press('Control+z')
        assert part() == moved, 'one undo should take back the whole lift'
        page.keyboard.press('Control+z')
        assert part() == start, 'one undo should take back the whole drag'

        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 80, cy, steps=6)
        slid = part()
        assert slid['x'] > start['x'] and slid['y'] == start['y'], f'first leg should slide along the floor: {slid}'
        expect(page.locator('#mode-floor')).to_have_attribute('aria-pressed', 'true')
        page.keyboard.down('Shift')
        expect(page.locator('#mode-height')).to_have_attribute('aria-pressed', 'true')
        page.mouse.move(cx + 80, cy - 90, steps=6)
        raised = part()
        assert raised['y'] > 50 and raised['x'] == slid['x'] and raised['z'] == slid['z'], f'holding Shift mid-drag should lift: {raised}'
        page.keyboard.up('Shift')
        expect(page.locator('#mode-floor')).to_have_attribute('aria-pressed', 'true')
        page.mouse.move(cx + 140, cy - 90, steps=6)
        again = part()
        assert again['y'] == raised['y'] and again['x'] > raised['x'], f'releasing Shift should slide again at the new height: {again}'
        page.keyboard.down('Alt')
        expect(page.locator('#snap')).to_have_attribute('aria-pressed', 'false')
        page.mouse.move(cx + 163, cy - 87, steps=6)
        page.keyboard.up('Alt')
        expect(page.locator('#snap')).to_have_attribute('aria-pressed', 'true')
        page.mouse.up()
        page.keyboard.press('Control+z')
        assert part() == start, f'the whole mixed drag should undo in one step: {part()}'

        page.keyboard.press('ArrowRight')
        page.keyboard.press('ArrowRight')
        page.keyboard.press('Shift+ArrowUp')
        page.keyboard.press('Alt+ArrowDown')
        assert part() == {'x': start['x'] + 20, 'y': start['y'] + 1, 'z': start['z'] + 10}, part()
        page.keyboard.press('Control+z')
        assert part() == start, 'quick nudges undo in one step'

        page.click('#lock')
        expect(page.locator('#lock')).to_have_attribute('aria-pressed', 'true')
        expect(page.locator('.row.sel')).to_contain_text('Locked')
        expect(page.locator('#editor [name=x]')).to_be_disabled()
        expect(page.locator('#editor [name=pose]')).to_be_disabled()
        expect(page.locator('#delete')).to_be_disabled()
        expect(page.locator('[data-rotate=y]')).to_have_attribute('aria-disabled', 'true')
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 150, cy, steps=8)
        page.mouse.up()
        page.keyboard.press('ArrowRight')
        page.keyboard.press('r')
        page.keyboard.press('Delete')
        assert part() == start, f'a locked board moved: {part()}'
        expect(page.locator('#parts li')).to_have_count(7)
        expect(page.locator('#editor-note')).to_contain_text('is locked. Unlock it first to delete it.')
        page.fill('#editor [name=name]', 'Fixed back')
        expect(page.locator('.row.sel .nm')).to_have_text('Fixed back')
        page.fill('#editor [name=name]', 'Back panel')
        page.reload()
        page.click('.view-tools [data-view=iso]')
        page.mouse.click(cx, cy)
        expect(page.locator('#lock')).to_have_attribute('aria-pressed', 'true')
        page.click('#lock')
        expect(page.locator('#editor [name=x]')).to_be_enabled()
        page.keyboard.press('ArrowRight')
        assert part()['x'] == start['x'] + 10, f'unlocked board should move again: {part()}'
        page.keyboard.press('Control+z')

        page.wait_for_timeout(500)
        idle = page.evaluate('woodworkingPlanner.framesDrawn()')
        page.wait_for_timeout(1000)
        assert page.evaluate('woodworkingPlanner.framesDrawn()') == idle, 'the 3D view keeps redrawing while nothing changes'

        page.click('#mode-height')
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx, cy - 100, steps=10)
        page.mouse.up()
        assert part()['y'] > 50 and part()['x'] == start['x'], f'Height mode did not lift the board: {part()}'
        page.keyboard.press('Control+z')
        page.click('#mode-floor')

        page.click('#snap')
        expect(page.locator('#snap')).to_have_attribute('aria-pressed', 'false')
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 137, cy + 3, steps=10)
        page.mouse.up()
        assert part()['x'] % 10 != 0, f'with Snap off the board should land between grid lines: {part()}'
        page.keyboard.press('Control+z')
        page.reload()
        expect(page.locator('#snap')).to_have_attribute('aria-pressed', 'false')
        page.click('#snap')
        expect(page.locator('#snap')).to_have_attribute('aria-pressed', 'true')

        expect(page.locator('[data-rotate=y]')).to_be_disabled()
        page.locator('#parts li').nth(4).locator('.row-main').click()
        shelf = lambda: page.evaluate('(() => { const p = woodworkingPlanner.project.parts[4]; return [p.pose, p.y] })()')
        lies = page.locator('#editor [name=pose]')
        page.click('[data-rotate=y]')
        assert shelf()[0] == '-z-x+y', shelf()
        expect(lies).to_have_value('-z-x+y')
        expect(lies.locator('option:checked')).to_have_text('Lying flat, length front–back, spun half a turn')
        expect(lies.locator('option')).to_have_count(7)
        expect(page.locator('#pose-note')).to_have_text('Spun half a turn from “Lying flat, length front–back”.')
        page.keyboard.press('r')
        assert shelf()[0] == '-x+z+y', f'two turns should face the board the other way: {shelf()}'
        page.click('[data-rotate=x]')
        assert shelf()[0] == '-x-y+z', shelf()
        page.wait_for_timeout(300)
        page.screenshot(path=str(HERE / 'tipped-1280.png'))
        page.keyboard.press('Control+z')
        assert shelf()[0] == '-x+z+y', f'one undo should take back only the Tip: {shelf()}'
        page.keyboard.press('Control+z')
        assert shelf()[0] == '-z-x+y', f'each rotation is its own undo step: {shelf()}'
        lies.select_option('+z+x+y')
        assert shelf()[0] == '+z+x+y', shelf()
        expect(lies.locator('option')).to_have_count(6)
        expect(page.locator('#pose-note')).to_be_hidden()
        expect(lies.locator('option:checked')).to_have_text('Lying flat, length front–back')
        page.keyboard.press('Control+z')
        assert shelf()[0] == '-z-x+y', shelf()
        page.focus('#field-pose')
        page.keyboard.press('Control+Shift+z')
        assert shelf()[0] == '+z+x+y', shelf()
        expect(lies).to_be_focused()
        expect(lies).to_have_value('+z+x+y')
        expect(lies.locator('option')).to_have_count(6)
        expect(lies.locator('option:checked')).to_have_text('Lying flat, length front–back')
        page.keyboard.press('Control+z')
        assert shelf()[0] == '-z-x+y', shelf()
        expect(lies).to_be_focused()
        expect(lies).to_have_value('-z-x+y')
        expect(lies.locator('option:checked')).to_have_text('Lying flat, length front–back, spun half a turn')

        assert page.evaluate('document.querySelector(".bar").getBoundingClientRect().height') < 60, 'top bar wrapped onto two rows'
        page.click('#potato-toggle')
        expect(page.locator('#potato-toggle')).to_have_attribute('aria-pressed', 'true')
        page.reload()
        expect(page.locator('#potato-toggle')).to_have_attribute('aria-pressed', 'true')
        page.mouse.click(cx, cy)
        expect(page.locator('.row.sel .nm')).to_have_text('Back panel')
        page.click('#potato-toggle')
        expect(page.locator('#potato-toggle')).to_have_attribute('aria-pressed', 'false')
        expect(page.locator('.row.sel .nm')).to_have_text('Back panel')

        expect(page.locator('#debug')).to_be_hidden()
        page.click('#debug-toggle')
        expect(page.locator('#debug')).to_contain_text('Graphics')
        expect(page.locator('#debug')).to_contain_text('CPU 3D')
        page.reload()
        expect(page.locator('#debug')).to_be_visible()
        page.wait_for_timeout(2300)
        expect(page.locator('#debug')).to_contain_text('0 per second')
        debug_text = page.inner_text('#debug')
        page.locator('#parts li').nth(3).locator('.row-main').click()
        before = part()
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx - 200, cy, steps=8)
        page.mouse.up()
        assert part() == before, 'dragging an unpicked board must turn the view, not move anything'
        page.wait_for_timeout(300)
        page.screenshot(path=str(HERE / 'moved-1280.png'))
        page.wait_for_timeout(1100)
        expect(page.locator('#debug')).not_to_contain_text(' 0 per second')
        page.click('#debug-toggle')
        expect(page.locator('#debug')).to_be_hidden()
        print(debug_text)
        page.close()

        page = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        expect(page.locator('#parts li')).to_have_count(7)
        focused = lambda: page.evaluate('document.activeElement.dataset.focus || document.activeElement.id || document.activeElement.tagName')
        part_id = lambda n: page.evaluate(f'woodworkingPlanner.project.parts[{n}].id')
        count = lambda: page.evaluate('woodworkingPlanner.project.parts.length')

        expect(page.locator('#viewport canvas')).to_have_attribute('role', 'application')
        expect(page.locator('#viewport canvas')).to_have_attribute('aria-roledescription', '3D view')
        expect(page.locator('#viewport canvas')).to_have_attribute('aria-label', re.compile(r'7 boards, 800 wide × 1000 high × 250 deep'))
        assert page.get_attribute('.view', 'aria-label') is None, 'the label belongs on the canvas, not the role-less div'

        page.locator('#parts li').nth(2).locator('.row-main').focus()
        page.keyboard.press('Enter')
        assert focused() == f'main:{part_id(2)}', f'Enter on a row dropped focus to {focused()}'
        page.keyboard.press('Tab')
        assert focused() == f'lock:{part_id(2)}', focused()
        page.keyboard.press('Enter')
        assert focused() == f'lock:{part_id(2)}', f'Lock dropped focus to {focused()}'
        page.keyboard.press('Enter')
        page.keyboard.press('Tab')
        page.keyboard.press('Enter')
        assert count() == 8 and focused() == f'main:{part_id(3)}', f'after Duplicate focus went to {focused()}'
        copied = page.evaluate('(() => { const p = woodworkingPlanner.project.parts[3]; return [p.x, p.y, p.z] })()')
        assert copied == [850, 0, 6], f'the copy should stand on the floor beside the side panel: {copied}'
        expect(page.locator('.warn')).to_have_count(0)
        page.keyboard.press('Tab')
        page.keyboard.press('Tab')
        page.keyboard.press('Tab')
        assert focused() == f'delete:{part_id(3)}', focused()
        page.keyboard.press('Enter')
        assert count() == 7 and focused() == f'main:{part_id(3)}', f'after Delete focus went to {focused()}'
        page.keyboard.press('Enter')
        page.keyboard.press('Tab')
        page.keyboard.press('Escape')
        assert focused() == f'main:{part_id(3)}', f'Escape on a row button dropped focus to {focused()}'

        page.locator('#parts li').nth(3).locator('.row-main').click()
        page.click('#editor [name=name]')
        page.keyboard.press('Escape')
        expect(page.locator('#editor')).to_be_hidden()
        assert focused() == f'main:{part_id(3)}', f'Escape in the editor dropped focus to {focused()}'
        page.locator('#parts li').nth(3).locator('.row-main').click()
        page.click('#delete')
        assert count() == 6 and focused() == f'main:{part_id(3)}', f'the editor Delete dropped focus to {focused()}'
        page.keyboard.press('Control+z')

        page.locator('#parts li').nth(3).locator('.row-main').click()
        for field in ['#field-species', '#field-pose']:
            page.focus(field)
            page.keyboard.press('Delete')
            page.keyboard.press('Backspace')
        assert count() == 7, 'Delete or Backspace in a Wood or Lies list deleted the board'

        shelf_turn = lambda: page.evaluate('woodworkingPlanner.project.parts[3].pose')
        page.focus('#editor [name=name]')
        page.keyboard.press('Escape')
        page.locator('#parts li').nth(3).locator('.row-main').click()
        page.focus('#lock')
        page.keyboard.press('r')
        page.focus('#field-species')
        page.keyboard.press('t')
        page.evaluate('document.activeElement.blur()')
        page.keyboard.press('l')
        assert shelf_turn() == '+x-z+y', f'R, T or L acted outside the 3D view and parts list: {shelf_turn()}'
        box = laid_out_box(page.locator('#viewport canvas'))
        page.mouse.click(box['x'] + 30, box['y'] + box['height'] - 30)
        page.locator('#parts li').nth(3).locator('.row-main').click()
        page.keyboard.press('r')
        assert shelf_turn() == '-z-x+y', f'R on the parts list did not turn the board: {shelf_turn()}'
        page.focus('#viewport canvas')
        page.keyboard.press('r')
        assert shelf_turn() == '-x+z+y', f'R in the 3D view did not turn the board: {shelf_turn()}'
        page.keyboard.press('Control+z')
        page.keyboard.press('Control+z')

        page.click('#lock')
        page.focus('#viewport canvas')
        page.keyboard.press('r')
        page.keyboard.press('Control+z')
        expect(page.locator('#lock')).to_have_attribute('aria-pressed', 'false')
        expect(page.locator('#redo')).to_be_enabled()

        page.fill('#editor [name=length]', '-3')
        expect(page.locator('#length-error')).to_be_visible()
        expect(page.locator('#length-error')).to_have_attribute('aria-live', 'polite')
        expect(page.locator('#length-error')).to_contain_text('above 0')
        expect(page.locator('#editor [name=length]')).to_have_attribute('aria-describedby', 'length-error')
        page.fill('#editor [name=x]', '20000')
        expect(page.locator('#x-error')).to_contain_text('10000')
        page.fill('#editor [name=length]', '700')
        expect(page.locator('#length-error')).to_be_hidden()
        assert page.get_attribute('#editor [name=length]', 'aria-describedby') is None
        page.keyboard.press('Control+z')

        page.focus('#parts li >> nth=0 >> .row-main')
        page.keyboard.press('Shift+Tab')
        page.focus('#snap')
        ring = page.evaluate('(() => { const s = getComputedStyle(document.getElementById("snap")); return [s.outlineStyle, s.outlineOffset] })()')
        assert ring == ['solid', '-2px'], f'the Snap focus ring is drawn outside its clipped group: {ring}'

        def contrast(a, b):
            def lum(rgb):
                vals = [int(v) / 255 for v in re.findall(r'\d+', rgb)[:3]]
                vals = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in vals]
                return 0.2126 * vals[0] + 0.7152 * vals[1] + 0.0722 * vals[2]
            hi, lo = sorted([lum(a), lum(b)], reverse=True)
            return (hi + 0.05) / (lo + 0.05)
        panel = page.evaluate('getComputedStyle(document.querySelector(".bar")).backgroundColor')
        for field in ['#project-name', '#editor [name=length]', '#field-species', '#units']:
            edge = page.evaluate(f'getComputedStyle(document.querySelector("{field}")).borderTopColor')
            assert contrast(edge, panel) >= 3, f'{field} border {edge} is {contrast(edge, panel):.2f}:1 on {panel}'

        page.click('#debug-toggle')
        expect(page.locator('#debug')).to_contain_text('Graphics')
        assert 'NaN' not in page.inner_text('#debug'), page.inner_text('#debug')
        page.wait_for_timeout(1200)
        assert 'NaN' not in page.inner_text('#debug'), page.inner_text('#debug')
        page.click('#debug-toggle')

        unreadable = '{"format":"woodworking-planner","version":1,"parts":[{"length":600,"x":10050}]}'
        page.evaluate(f'localStorage.setItem("woodworking-planner:project", {unreadable!r})')
        page.reload()
        expect(page.locator('#file-error')).to_be_visible()
        expect(page.locator('#file-error')).to_contain_text('could not be opened')
        expect(page.locator('#file-error')).to_contain_text('Part 1 has an invalid x')
        expect(page.locator('#file-error')).to_contain_text('A copy of it is kept in this browser')
        stored = page.evaluate('[localStorage.getItem("woodworking-planner:project"), localStorage.getItem("woodworking-planner:unreadable-project")]')
        assert stored == [unreadable, unreadable], f'the unreadable save was overwritten: {stored}'
        page.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(page.locator('#parts li')).to_have_count(7)
        stored = page.evaluate('[localStorage.getItem("woodworking-planner:project"), localStorage.getItem("woodworking-planner:unreadable-project")]')
        assert stored == [unreadable, unreadable], f'the unreadable save was overwritten by a Units switch: {stored}'
        expect(page.locator('#save-state')).to_have_text('Saved project could not be opened')
        page.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        page.click('#add')
        assert page.evaluate('localStorage.getItem("woodworking-planner:unreadable-project")') == unreadable
        page.evaluate('localStorage.clear()')
        page.close()

        full = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        full.on('pageerror', lambda e: errors.append(str(e)))
        full.add_init_script(f'''localStorage.setItem("woodworking-planner:project", {unreadable!r});
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {{
                if (key === "woodworking-planner:unreadable-project") throw new Error("full");
                return setItem.call(this, key, value);
            }};''')
        full.goto(URL)
        expect(full.locator('#file-error')).to_contain_text('could not be opened')
        expect(full.locator('#file-error')).to_contain_text('A copy of it could not be kept in this browser')
        expect(full.locator('#file-error')).not_to_contain_text('A copy of it is kept')
        full.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        full.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        assert full.evaluate('localStorage.getItem("woodworking-planner:project")') == unreadable, 'a Units switch replaced the only copy of the unreadable save'
        full.close()

        old = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        old.on('pageerror', lambda e: errors.append(str(e)))
        old.add_init_script('delete Element.prototype.checkVisibility')
        old.goto(URL)
        expect(old.locator('#parts li')).to_have_count(7)
        assert old.evaluate('typeof Element.prototype.checkVisibility') == 'undefined'
        old_errors = len(errors)
        old.locator('#parts li').nth(2).locator('.row-main').click()
        old.focus('.row.sel [data-focus^="delete:"]')
        old.keyboard.press('Enter')
        expect(old.locator('#parts li')).to_have_count(6)
        third = old.evaluate('woodworkingPlanner.project.parts[2].id')
        assert old.evaluate('document.activeElement.dataset.focus') == f'main:{third}', 'focus was not restored without checkVisibility'
        assert len(errors) == old_errors, f'focus restore without checkVisibility threw: {errors[old_errors:]}'
        old.close()

        phone = browser.new_page(locale='en-GB', viewport={'width': 360, 'height': 800})
        phone.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        phone.on('pageerror', lambda e: errors.append(str(e)))
        phone.goto(URL)
        expect(phone.locator('#parts li')).to_have_count(7)
        order = phone.evaluate('''[".view", ".tabs", ".parts", ".cut", ".inspector"].map((s) => document.querySelector(s))
            .every((node, i, all) => i === 0 || all[i - 1].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)''')
        assert order, 'the DOM does not follow the phone order: view, tabs, panels'

        phone.focus('#menu-toggle')
        phone.keyboard.press('Enter')
        expect(phone.locator('#starter')).to_be_visible()
        phone.focus('#starter')
        phone.keyboard.press('Enter')
        expect(phone.locator('#starter')).to_be_hidden()
        assert phone.evaluate('document.activeElement.id') == 'menu-toggle', 'closing the menu from inside lost focus'

        phone.focus('.tabs [data-tab=parts]')
        for n in range(7):
            phone.keyboard.press('Tab')
            covered = phone.evaluate('''(() => {
                const el = document.activeElement, r = el.getBoundingClientRect();
                const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return el.contains(hit) ? null : `${el.dataset.focus} under ${hit?.className}`;
            })()''')
            assert covered is None, f'a focused row is hidden: {covered}'

        phone_shapes = phone.locator('.add-bar .add-shapes button')
        expect(phone_shapes).to_have_text(['▭Board', '○Disc', '━Dowel', '◜Arc', '◺Triangle', 'Free'])
        sizes = [laid_out_box(phone_shapes.nth(i)) for i in range(6)]
        assert all(box['width'] >= 44 and box['height'] >= 44 for box in sizes), f'phone shape buttons are under 44 px: {sizes}'
        assert len({round(box['y']) for box in sizes}) == 1, f'the phone shape buttons do not sit in one row: {sizes}'
        phone.click('.add-bar [data-add-shape=dowel]')
        expect(phone.locator('.tabs [data-tab=edit]')).to_have_attribute('aria-pressed', 'true')
        expect(phone.locator('#view-sel')).to_contain_text('⌀30 × 450 dowel')
        expect(phone.locator('#cut-from')).to_have_text('Cut from ⌀30 × 450 dowel rod')
        phone.click('.tabs [data-tab=cut]')
        expect(phone.locator('#cut-rows')).to_contain_text('Dowel rod')
        assert phone.evaluate('document.documentElement.scrollWidth') <= 360, 'horizontal scroll with a dowel'
        phone.keyboard.press('Control+z')

        status = phone.evaluate('getComputedStyle(document.getElementById("save-state")).display')
        assert status != 'none', 'the save status is removed on phones'
        phone.evaluate('() => { Storage.prototype.setItem = () => { throw new Error("full") }; }')
        phone.click('.tabs [data-tab=parts]')
        phone.click('#add-phone')
        expect(phone.locator('#save-state')).to_have_text('Could not save in this browser')
        size = phone.locator('#save-state').bounding_box()
        assert size and size['width'] > 50 and size['height'] > 8, f'the save failure is not shown on phones: {size}'
        phone.close()

        for width in (360, 320):
            for scheme in ('light', 'dark'):
                narrow = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 640}, color_scheme=scheme)
                narrow.on('console', lambda m: m.type == 'error' and errors.append(m.text))
                narrow.on('pageerror', lambda e: errors.append(str(e)))
                narrow.goto(URL)
                expect(narrow.locator('#parts li')).to_have_count(7)
                narrow.click('.tabs [data-tab=cut]')
                fit = narrow.evaluate('''(() => {
                    const wrap = document.querySelector(".table-wrap");
                    return [wrap.scrollWidth, wrap.clientWidth, document.documentElement.scrollWidth];
                })()''')
                assert fit[0] <= fit[1] and fit[2] <= width, f'at {width} px the cut list scrolls sideways: {fit}'
                overlaps = narrow.evaluate('''[...document.querySelectorAll("#cut-rows tr")].flatMap((tr) => {
                    const boxes = [...tr.children].map((td) => td.getBoundingClientRect());
                    return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).map(() => tr.textContent));
                })''')
                assert not overlaps, f'at {width} px cut-list cells overlap: {overlaps}'
                cut_list = narrow.get_by_role('table')
                expect(cut_list.get_by_role('columnheader')).to_have_count(6)
                expect(cut_list.get_by_role('row')).to_have_count(4)
                expect(cut_list.get_by_role('cell', name='0.0048 m³', exact=True)).to_have_count(1)
                expect(cut_list.get_by_role('cell', name='Bottom, Shelf, Top', exact=True)).to_have_count(1)
                if scheme == 'light':
                    narrow.screenshot(path=str(HERE / f'cut-{width}.png'), full_page=True)

                narrow.click('.tabs [data-tab=parts]')
                narrow.locator('#parts li').nth(4).locator('.row-main').click()
                narrow.click('.tabs [data-tab=edit]')
                narrow.click('#corners-box .choice:has-text("Rounded")')
                for radius in ['20', '122']:
                    narrow.fill('#editor [name=cornerRadius]', radius)
                    outside = narrow.evaluate(CORNERS_OUTSIDE)
                    assert not outside, f'at {width} px with radius {radius} these corner boxes leave the outline: {outside}'
                narrow.locator('#corner-pick').screenshot(path=str(HERE / f'corners-{width}-{scheme}.png'))
                narrow.click('#corners-box .choice:has-text("Cut")')
                for length, across in [('20', '20'), ('191', '61'), ('382', '122'), ('382', '20'), ('20', '122')]:
                    narrow.fill('#editor [name=cutLength]', length)
                    narrow.fill('#editor [name=cutWidth]', across)
                    outside = narrow.evaluate(CORNERS_OUTSIDE)
                    assert not outside, f'at {width} px with a {length} × {across} cut these corner boxes leave the outline: {outside}'
                narrow.locator('#corner-pick').screenshot(path=str(HERE / f'corners-cut-{width}-{scheme}.png'))
                narrow.click('#corners-box .choice:has-text("Rounded")')

                def clear_of_bars(selector='document.activeElement'):
                    return narrow.evaluate(f'''(() => {{
                        const el = {selector}, r = el.getBoundingClientRect();
                        const bottoms = [".add-bar", "#save-state.failed"].map((s) => document.querySelector(s)?.getBoundingClientRect().top ?? Infinity);
                        const top = document.querySelector(".tabs").getBoundingClientRect().bottom;
                        return r.top - 3 >= top && r.bottom + 3 <= Math.min(...bottoms) ? null : `${{el.name || el.id}} at ${{r.top}}–${{r.bottom}}`;
                    }})()''')

                for failing in [False, True]:
                    if failing:
                        narrow.evaluate('() => { Storage.prototype.setItem = () => { throw new Error("full") }; }')
                        narrow.fill('#editor [name=name]', 'Shelf 2')
                        expect(narrow.locator('#save-state')).to_have_text('Could not save in this browser')
                    narrow.evaluate('window.scrollTo(0, 0)')
                    narrow.focus('#editor [name=name]')
                    while narrow.evaluate('!!document.activeElement.closest("#editor")'):
                        covered = clear_of_bars()
                        assert covered is None, f'at {width} px a focused field sits under a bar: {covered}'
                        narrow.keyboard.press('Tab')
                    narrow.evaluate('''(() => {
                        const field = document.querySelector("#editor [name=x]");
                        const cover = document.querySelector("#save-state.failed") ?? document.querySelector(".add-bar");
                        scrollBy(0, field.getBoundingClientRect().top - cover.getBoundingClientRect().top + 12);
                    })()''')
                    field = laid_out_box(narrow.locator('#editor [name=x]'))
                    narrow.mouse.click(field['x'] + field['width'] / 2, field['y'] + 6)
                    expect(narrow.locator('#editor [name=x]')).to_be_focused()
                    covered = clear_of_bars()
                    assert covered is None, f'at {width} px a tapped field stays under the Add bar: {covered}'
                    narrow.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
                    covered = clear_of_bars('document.getElementById("delete")')
                    assert covered is None, f'at {width} px the last field cannot scroll clear of the Add bar: {covered}'

                status = laid_out_box(narrow.locator('#save-state'))
                bar = laid_out_box(narrow.locator('.add-bar'))
                assert status['y'] >= 0 and status['y'] + status['height'] <= bar['y'] + 0.5 and status['width'] > 200, \
                    f'at {width} px the failed save is not shown just above the Add bar: {status} {bar}'
                expect(narrow.locator('#save-state')).to_have_attribute('role', 'status')
                if scheme == 'light':
                    narrow.screenshot(path=str(HERE / f'failed-{width}.png'))
                narrow.close()

        zoomed = browser.new_page(locale='en-GB', viewport={'width': 320, 'height': 256})
        zoomed.on('pageerror', lambda e: errors.append(str(e)))
        zoomed.goto(URL)
        expect(zoomed.locator('#parts li')).to_have_count(7)
        inside = zoomed.evaluate('''(() => {
            const view = document.querySelector(".view").getBoundingClientRect();
            return [".view-tools", ".move-tools"].every((s) => {
                const r = document.querySelector(s).getBoundingClientRect();
                return r.top >= view.top && r.bottom <= view.bottom;
            });
        })()''')
        assert inside, 'at 320 × 256 the camera or move tools sit outside the 3D view'
        zoomed.locator('#parts li').last.locator('.row-main').click()
        for tab, last in [('parts', '#parts li:last-child .row-main'), ('edit', '#delete'), ('cut', '#totals')]:
            zoomed.click(f'.tabs [data-tab={tab}]')
            reachable = zoomed.evaluate(f'''(() => {{
                const el = document.querySelector("{last}");
                el.scrollIntoView({{ block: "center" }});
                const r = el.getBoundingClientRect();
                return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            }})()''')
            assert reachable, f'at 320 × 256 the end of the {tab} panel cannot be scrolled into view'
        expect(zoomed.locator('.add-bar')).to_be_hidden()
        zoomed.click('.tabs [data-tab=parts]')
        last_item = zoomed.locator('.add-bar [data-add-shape=free]')
        box = last_item.bounding_box()
        assert box and box['y'] >= 0 and box['y'] + box['height'] <= 256 and box['x'] + box['width'] <= 320, f'at 320 × 256 the last shape button is cut off: {box}'
        clipped = zoomed.evaluate('[...document.querySelectorAll(".add-bar .add-shapes button")].filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent)')
        assert not clipped, f'at 320 px these shape buttons cut their names off: {clipped}'
        zoomed.screenshot(path=str(HERE / 'zoom-400.png'), full_page=True)
        zoomed.close()

        wide = browser.new_page(locale='en-GB', viewport={'width': 680, 'height': 900})
        wide.on('pageerror', lambda e: errors.append(str(e)))
        wide.goto(URL)
        wide.click('.tabs [data-tab=parts]')
        wide.locator('#parts li').nth(4).locator('.row-main').click()
        wide.click('.tabs [data-tab=edit]')
        for corners, sizes in [('Rounded', {'cornerRadius': '122'}), ('Cut', {'cutLength': '382', 'cutWidth': '122'})]:
            wide.click(f'#corners-box .choice:has-text("{corners}")')
            for name, value in sizes.items():
                wide.fill(f'#editor [name={name}]', value)
            outside = wide.evaluate(CORNERS_OUTSIDE)
            assert not outside, f'at 680 px the widened {corners} sketch leaves these corner boxes outside: {outside}'
        wide.close()

        shaped = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        shaped.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        shaped.on('pageerror', lambda e: errors.append(str(e)))
        shaped.goto(URL)
        expect(shaped.locator('#parts li')).to_have_count(7)
        active = lambda: shaped.evaluate('[document.activeElement.name, document.activeElement.value || document.activeElement.id]')
        shape_of = lambda n: shaped.evaluate(f'woodworkingPlanner.project.parts[{n}].shape')

        shaped.locator('#parts li').nth(4).locator('.row-main').click()
        expect(shaped.locator('#editor input[name=shape][value=board]')).to_be_checked()
        shaped.focus('#editor input[name=shape][value=board]')
        shaped.keyboard.press('ArrowRight')
        assert shape_of(4) == 'disc', shape_of(4)
        assert active() == ['shape', 'disc'], f'switching shape with an arrow key lost focus: {active()}'
        ring = shaped.evaluate('getComputedStyle(document.activeElement.closest(".choice")).outlineStyle')
        assert ring == 'solid', f'the focused shape has no visible focus ring: {ring}'
        expect(shaped.locator('#editor [name=diameter]')).to_be_visible()
        expect(shaped.locator('#editor [name=length]')).to_be_hidden()
        expect(shaped.locator('#corners-box')).to_be_hidden()
        expect(shaped.locator('#cut-from')).to_have_text('Cut from 400 × 400 × 18')
        shaped.keyboard.press('ArrowLeft')
        assert shape_of(4) == 'board' and active() == ['shape', 'board'], active()
        expect(shaped.locator('#editor [name=length]')).to_have_value('764')
        assert shaped.evaluate('[...document.querySelectorAll("#sizes .field:not([hidden])")].map((f) => f.dataset.field).join()') == 'length,width,thickness'
        shaped.wait_for_timeout(1300)
        shaped.keyboard.press('ArrowRight')
        shaped.keyboard.press('Control+z')
        assert shape_of(4) == 'board' and active() == ['shape', 'board'], f'Ctrl+Z on a shape radio: {shape_of(4)} {active()}'

        shapes = shaped.get_by_role('group', name='Add a piece')
        expect(shapes.get_by_role('button')).to_have_count(6)
        for name in ['Add board', 'Add disc', 'Add dowel', 'Add arc', 'Add triangle', 'Add free shape']:
            expect(shapes.get_by_role('button', name=name, exact=True)).to_be_visible()
        widths = [laid_out_box(shapes.get_by_role('button').nth(i))['width'] for i in range(6)]
        assert max(widths) - min(widths) < 1, f'the shape buttons are not the same size: {widths}'
        clipped = shaped.evaluate('[...document.querySelectorAll(".parts .add-shapes button")].filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent)')
        assert not clipped, f'these shape buttons cut their names off: {clipped}'
        shapes.get_by_role('button', name='Add disc').focus()
        shaped.keyboard.press('Enter')
        expect(shaped.locator('#parts li')).to_have_count(8)
        assert shaped.evaluate('document.activeElement.dataset.addShape') == 'disc', f'adding a disc lost focus: {active()}'
        expect(shaped.locator('.row.sel .nm')).to_have_text('Disc')
        expect(shaped.locator('.row.sel .dim')).to_have_text('⌀400 × 18')
        expect(shaped.locator('.row.sel svg.sil')).to_have_attribute('aria-hidden', 'true')
        expect(shaped.locator('#cut-rows')).to_contain_text('400 × 400 × 18')
        expect(shaped.locator('#cut-rows .shape-note')).to_have_text(['Disc ⌀400'])
        expect(shaped.locator('#totals')).to_contain_text('8 pieces')
        expect(shaped.locator('#viewport canvas')).to_have_attribute('aria-label', re.compile(r'8 pieces \(7 boards, 1 disc\)'))
        disc = shaped.evaluate('woodworkingPlanner.project.parts.at(-1)')
        assert disc['x'] >= 850 and disc['shape'] == 'disc', disc

        shaped.click('#add')
        expect(shaped.locator('#parts li')).to_have_count(9)
        expect(shaped.locator('#corner-pick')).to_be_hidden()
        shaped.click('#corners-box .choice:has-text("Rounded")')
        expect(shaped.locator('#corner-pick')).to_be_visible()
        expect(shaped.get_by_label('Bottom left')).to_be_checked()
        outside = shaped.evaluate(CORNERS_OUTSIDE)
        assert not outside, f'these corner boxes leave the outline: {outside}'
        shaped.get_by_label('Bottom left').uncheck()
        shaped.get_by_label('Bottom right').uncheck()
        assert active() == ['cornerBottomRight', 'on'], f'ticking a corner lost focus: {active()}'
        expect(shaped.locator('.row.sel .dim')).to_have_text('600 × 200 × 18 · R20 ×2')
        expect(shaped.locator('#cut-rows')).to_contain_text('R20 ×2 corners (same side)')
        expect(shaped.locator('#cut-rows')).to_contain_text('600 × 200 × 18')
        shaped.get_by_label('Bottom right').check()
        shaped.keyboard.press('Control+z')
        expect(shaped.get_by_label('Bottom right')).not_to_be_checked()
        shaped.keyboard.press('Control+z')
        expect(shaped.get_by_label('Bottom right')).to_be_checked()
        expect(shaped.get_by_label('Bottom left')).not_to_be_checked()
        shaped.keyboard.press('Control+Shift+z')
        expect(shaped.get_by_label('Bottom right')).not_to_be_checked()
        shaped.fill('#editor [name=cornerRadius]', '150')
        expect(shaped.locator('#cornerRadius-error')).to_have_text('Enter a radius above 0, up to 100 mm (half the width).')
        expect(shaped.locator('#editor [name=cornerRadius]')).to_have_attribute('aria-describedby', 'cornerRadius-error')
        shaped.fill('#editor [name=cornerRadius]', '30')
        expect(shaped.locator('#cornerRadius-error')).to_be_hidden()
        shaped.fill('#editor [name=width]', '40')
        expect(shaped.locator('#width-error')).to_contain_text('at least 60 mm')
        width = shaped.locator('#editor [name=width]')
        shaped.fill('#editor [name=cornerRadius]', '25')
        expect(shaped.locator('#editor [name=cornerRadius]')).to_be_focused()
        expect(width).to_have_value('40')
        expect(width).to_have_attribute('aria-invalid', 'true')
        expect(shaped.locator('#width-error')).to_have_text('Enter at least 50 mm: twice the corner radius.')
        shaped.locator('#width-error').evaluate(WATCH_NOTE)
        name = shaped.input_value('#editor [name=name]')
        shaped.fill('#editor [name=name]', 'Rounded')
        shaped.wait_for_function(REREAD, timeout=5000)
        expect(shaped.locator('#width-error')).to_have_text('Enter at least 50 mm: twice the corner radius.')
        shaped.fill('#editor [name=name]', name)
        shaped.click('#corners-box .choice:has-text("Square")')
        expect(width).to_have_value('40')
        expect(shaped.locator('#width-error')).to_be_hidden()
        expect(width).not_to_have_attribute('aria-invalid', 'true')
        assert shaped.evaluate('woodworkingPlanner.project.parts.at(-1).width') == 40, 'the width the error was about was not applied once it fitted'
        shaped.click('#undo')
        expect(shaped.locator('#editor input[name=corners][value=square]')).to_be_checked()
        shaped.click('#undo')
        expect(shaped.locator('#editor input[name=corners][value=rounded]')).to_be_checked()
        expect(width).to_have_value('200')
        shaped.fill('#editor [name=cornerRadius]', '30')
        shaped.click('#corners-box .choice:has-text("Cut")')
        expect(shaped.locator('#editor [name=cutLength]')).to_be_visible()
        expect(shaped.locator('.row.sel .dim')).to_have_text('600 × 200 × 18 · cut 50 × 50 ×2')
        shaped.fill('#editor [name=cutLength]', '300')
        shaped.fill('#editor [name=cutWidth]', '100')
        outside = shaped.evaluate(CORNERS_OUTSIDE)
        assert not outside, f'with the largest cut these corner boxes leave the outline: {outside}'
        shaped.fill('#editor [name=cutLength]', '50')
        shaped.fill('#editor [name=cutWidth]', '50')
        shaped.click('#corners-box .choice:has-text("Rounded")')
        shaped.wait_for_timeout(1300)

        shaped.click('#lock')
        for name in ['shape', 'corners', 'cornerTopLeft', 'cornerRadius']:
            expect(shaped.locator(f'#editor [name={name}]').first).to_be_disabled()
        shaped.click('#lock')

        shaped.click('.shape-pick .choice:has-text("Arc")')
        expect(shaped.locator('#arc-inner')).to_contain_text('Inner radius 340 mm')
        shaped.fill('#editor [name=bandWidth]', '500')
        expect(shaped.locator('#bandWidth-error')).to_contain_text('less than the outer radius')
        shaped.fill('#editor [name=sweep]', '400')
        expect(shaped.locator('#sweep-error')).to_contain_text('1° to 360°')
        shaped.click('#undo')
        expect(shaped.locator('#editor input[name=shape][value=board]')).to_be_checked()
        expect(shaped.locator('.row.sel .dim')).to_have_text('600 × 200 × 18 · R30 ×2')

        shaped.reload()
        expect(shaped.locator('#parts li')).to_have_count(9)
        expect(shaped.locator('#parts li').last.locator('.dim')).to_have_text('600 × 200 × 18 · R30 ×2')
        shaped.wait_for_timeout(500)
        shaped.screenshot(path=str(HERE / 'shapes-1280.png'))

        shaped.click('.parts [data-add-shape=triangle]')
        expect(shaped.locator('.row.sel .nm')).to_have_text('Triangle')
        triangle_pose = lambda: shaped.evaluate('woodworkingPlanner.project.parts.at(-1).pose')
        start_pose = triangle_pose()
        canvas = shaped.locator('#viewport canvas')
        shaped.wait_for_timeout(400)
        before = canvas.screenshot()
        shaped.click('[data-rotate=z]')
        shaped.click('[data-rotate=z]')
        assert triangle_pose() != start_pose, f'two Rolls left the triangle as it was: {triangle_pose()}'
        triangle_y = shaped.evaluate('woodworkingPlanner.project.parts.at(-1).y')
        assert triangle_y == 0, f'two Rolls lifted the triangle off the floor to y {triangle_y}'
        expect(shaped.locator('#editor [name=pose] option:checked')).to_have_text('Lying flat, length left–right, flipped end over end')
        shaped.wait_for_timeout(400)
        assert canvas.screenshot() != before, 'two Rolls did not change how the triangle is drawn'
        shaped.click('[data-rotate=z]')
        shaped.click('[data-rotate=z]')
        assert triangle_pose() == start_pose, f'four Rolls should bring the triangle back: {triangle_pose()}'

        shaped.click('.parts [data-add-shape=arc]')
        for name, value in [('outerRadius', '1234.5'), ('bandWidth', '234.5'), ('sweep', '123.5'), ('thickness', '45.5')]:
            shaped.fill(f'#editor [name={name}]', value)
        expect(shaped.locator('.row.sel .dim')).to_have_text('Arc R1234.5 × 234.5 × 123.5° × 45.5')
        for target in ['.row.sel .dim', '#view-sel']:
            fits = shaped.evaluate(f'(() => {{ const e = document.querySelector("{target}"); return e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right; }})()')
            assert fits, f'{target} cuts off a long size'
        shaped.add_style_tag(content='* { letter-spacing: 0.12em !important; word-spacing: 0.16em !important; line-height: 1.5 !important; }')
        clipped = shaped.evaluate('[...document.querySelectorAll(".shape-pick .choice")].filter((c) => c.lastElementChild.getBoundingClientRect().right > c.getBoundingClientRect().right + 0.5).map((c) => c.textContent)')
        assert not clipped, f'with WCAG text spacing these shape names overflow their cell: {clipped}'
        shaped.evaluate('localStorage.clear()')
        shaped.close()

        board = lambda name, length, width, pose, **at: {'name': name, 'length': length, 'width': width, 'thickness': 18, 'pose': pose, **at}
        cabinet = json.dumps({'format': 'woodworking-planner', 'version': 3, 'name': 'Cabinet', 'joints': [], 'parts': [
            board('Left side', 1000, 244, '+y+z+x'), board('Right side', 1000, 244, '+y+z+x', x=782),
            board('Bottom', 764, 244, '+x-z+y', x=18), board('Top', 764, 244, '+x-z+y', x=18, y=982),
            board('Door', 1000, 800, '+y-x+z', z=244)]})
        joined = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        joined.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        joined.on('pageerror', lambda e: errors.append(str(e)))
        joined.goto(URL)
        joined.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(cabinet)})')
        joined.reload()
        expect(joined.locator('#parts li')).to_have_count(5)
        row = lambda name: joined.locator('#parts li').filter(has=joined.locator('.nm', has_text=re.compile(f'^{name}$')))
        spots = lambda name: joined.evaluate(f'JSON.stringify(woodworkingPlanner.project.parts.filter(p => p.name === "{name}").map(p => [p.x, p.y, p.z]))')
        hinge_open = lambda: joined.evaluate('woodworkingPlanner.project.joints.find((j) => j.kind === "hinge").open')
        expect(joined.locator('#hardware-empty')).to_be_visible()

        row('Bottom').locator('.row-main').click()
        expect(joined.locator('#joints-empty')).to_be_visible()
        joined.click('#joint-add-open')
        expect(joined.locator('#joint-other option')).to_have_text(['Left side', 'Right side', 'Door'])
        joined.select_option('#joint-kind', 'screws')
        joined.click('#joint-add-ok')
        expect(row('Bottom').locator('.tag')).to_have_text('Joined to Left side')
        expect(row('Left side').locator('.tag')).to_have_text('Joined to Bottom')
        expect(joined.locator('#hardware-rows')).to_contain_text('Screw')
        expect(joined.locator('#hardware-rows')).to_contain_text('4 × 45')
        expect(joined.locator('#totals')).to_contain_text('2 hardware items')
        card = joined.locator('details.joint[open]')
        expect(card.locator('summary')).to_contain_text('Screws · to Left side')
        card.locator('[data-jf=count]').fill('0')
        expect(card.locator('.joint-error')).to_contain_text('whole number')
        before_rename = len(errors)
        joined.fill('#editor [name=name]', 'Bottom board')
        joined.fill('#editor [name=name]', 'Bottom')
        assert len(errors) == before_rename, f'editing Name with a joint field still invalid threw: {errors[before_rename:]}'
        card.locator('[data-jf=count]').fill('0')
        expect(card.locator('.joint-error')).to_have_attribute('aria-live', 'polite')
        error_id = card.locator('.joint-error').get_attribute('id')
        assert error_id, 'a joint error needs an id for aria-describedby'
        expect(card.locator('[data-jf=count]')).to_have_attribute('aria-describedby', error_id)
        card.locator('[data-jf=count]').fill('4')
        expect(card.locator('.joint-error')).to_be_empty()
        expect(card.locator('[data-jf=count]')).not_to_have_attribute('aria-describedby', re.compile('.'))
        card.locator('[data-jf=glued]').check()
        expect(joined.locator('#hardware-rows')).to_contain_text('Wood glue')
        expect(card.locator('[data-jf-act=suggest]')).to_be_visible()
        card.locator('[data-jf-act=suggest]').click()
        expect(joined.locator('#totals')).to_contain_text('2 hardware items')
        expect(card.locator('[data-jf-act=suggest]')).to_be_hidden()
        expect(card.locator('.joint-said')).to_have_attribute('aria-live', 'polite')
        expect(card.locator('.joint-said')).to_have_text('Set to the suggested sizes.')
        assert joined.evaluate('document.activeElement.matches("details.joint[open] summary")'), \
            f'Use suggested sizes dropped focus to {joined.evaluate("document.activeElement.tagName")}'
        joined.click('#joint-add-open')
        expect(joined.locator('#joint-other option', has_text='Left side')).to_be_disabled()
        joined.click('#joint-add-cancel')

        row('Door').locator('.row-main').click()
        joined.click('#joint-add-open')
        joined.select_option('#joint-kind', 'hinge')
        joined.select_option('#joint-other', label='Left side')
        expect(joined.locator('#joint-add-note')).to_have_text('Door will swing on Left side.')
        joined.click('#joint-add-ok')
        expect(row('Door').locator('.tag')).to_have_text('Swings on Left side')
        expect(joined.locator('#view-hint')).to_contain_text('swing it on its hinge')
        expect(joined.locator('#swing-help')).to_be_visible()
        expect(joined.locator('#hardware-rows')).to_contain_text('Butt hinge')
        joined.locator('details.joint[open] input[type=number][data-jf=open]').fill('90')
        expect(joined.locator('#view-sel')).to_contain_text('open 90°')
        expect(row('Door').locator('.tag')).to_have_text('Swings on Left side · open 90°')
        expect(row('Door').locator('.warn')).to_have_text('Doesn’t fit its stock')
        expect(joined.locator('.warn:not(:empty):visible')).to_have_count(1)
        joined.locator('details.joint[open] input[type=number][data-jf=open]').fill('200')
        expect(joined.locator('details.joint[open] .joint-error')).to_contain_text('up to how far it opens')
        assert hinge_open() == 90

        canvas = laid_out_box(joined.locator('#viewport canvas'))
        def grab_spot():
            for fy in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]:
                for fx in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]:
                    x, y = canvas['x'] + canvas['width'] * fx, canvas['y'] + canvas['height'] * fy
                    joined.mouse.move(x, y)
                    if joined.evaluate('document.querySelector("#viewport canvas").style.cursor') == 'grab':
                        return x, y
            raise AssertionError('the picked piece is nowhere in the 3D view')
        def drag(spot, dx, dy):
            joined.mouse.move(*spot)
            joined.mouse.down()
            joined.mouse.move(spot[0] + dx, spot[1] + dy, steps=10)
            joined.mouse.up()
        door_before = spots('Door')
        drag(grab_spot(), 120, 0)
        swung = hinge_open()
        assert swung != 90 and swung % 5 == 0, f'dragging the door did not swing it in 5° steps: {swung}'
        assert spots('Door') == door_before, 'swinging must not move where the door is fixed'
        joined.keyboard.press('Control+z')
        assert hinge_open() == 90, f'one undo should take back the whole swing: {hinge_open()}'

        row('Top').locator('.row-main').click()
        joined.click('#joint-add-open')
        joined.select_option('#joint-other', label='Door')
        expect(joined.locator('#joint-add-note')).to_contain_text('Close it first')
        expect(joined.locator('#joint-add-ok')).to_be_disabled()
        joined.click('#joint-add-cancel')

        row('Bottom').locator('.row-main').click()
        side_before, right_before = spots('Left side'), spots('Right side')
        drag(grab_spot(), 0, 70)
        assert spots('Left side') != side_before, 'dragging the bottom did not carry the side it is screwed to'
        assert spots('Right side') == right_before, 'a piece that is not joined moved with the assembly'
        joined.keyboard.press('Control+z')
        assert spots('Left side') == side_before

        row('Left side').locator('.row-main').click()
        joined.click('#lock')
        row('Bottom').locator('.row-main').click()
        expect(joined.locator('#editor [name=x]')).to_be_disabled()
        expect(joined.locator('#field-pose')).to_be_disabled()
        expect(joined.locator('[data-rotate=y]')).to_have_attribute('aria-disabled', 'true')
        row('Door').locator('.row-main').click()
        joined.locator('details.joint[open] [data-jf-act=close]').click()
        assert hinge_open() == 0, 'a door hinged on a locked piece should still swing'
        row('Left side').locator('.row-main').click()
        joined.click('#lock')

        row('Door').locator('.row-main').click()
        door_card = joined.locator('details.joint[open]')
        door_card.locator('[data-jf-act=open-full]').click()
        joined.click('#lock')
        door_card.locator('[data-jf=opensTo]').fill('30')
        expect(door_card.locator('.joint-error')).to_contain_text('would swing Door, which is locked')
        expect(door_card.locator('[data-jf=opensTo]')).to_have_attribute('aria-describedby', door_card.locator('.joint-error').get_attribute('id'))
        assert hinge_open() == 180, f'lowering Opens up to swung a locked door to {hinge_open()}'
        door_card.locator('[data-jf=hingeType]').select_option('concealed')
        expect(door_card.locator('.joint-error')).to_contain_text('would swing Door, which is locked')
        expect(door_card.locator('[data-jf=hingeType]')).to_have_value('butt')
        assert hinge_open() == 180, f'changing the hinge type swung a locked door to {hinge_open()}'
        locked_door = re.compile('would swing Door, which is locked')
        remove_hinge = door_card.locator('[data-jf-act=remove]')
        expect(remove_hinge).to_have_attribute('aria-disabled', 'true')
        remove_hinge.focus()
        assert joined.evaluate('document.activeElement.dataset.jfAct') == 'remove', 'Remove joint must stay focusable while it is off'
        joined.keyboard.press('Enter')
        expect(door_card.locator('.joint-error')).to_have_text(locked_door)
        expect(door_card.locator('.joint-error')).to_be_visible()
        assert joined.evaluate('woodworkingPlanner.project.joints.length') == 2, 'Remove joint took off the hinge of a locked open door'
        door_card.locator('.joint-error').evaluate(WATCH_NOTE)
        joined.keyboard.press('Enter')
        joined.wait_for_function(REREAD)
        expect(door_card.locator('.joint-error')).to_have_text(locked_door)
        look = remove_hinge.evaluate('(b) => [getComputedStyle(b).opacity, getComputedStyle(b).color, getComputedStyle(b).borderTopStyle]')
        muted = joined.evaluate('getComputedStyle(document.querySelector(".help")).color')
        assert look == ['1', muted, 'dashed'], f'Remove joint should look off in muted text with a dashed edge, at full opacity so its focus ring keeps its contrast: {look}'
        row('Left side').locator('.row-main').click()
        expect(joined.locator('#delete')).to_have_attribute('aria-disabled', 'true')
        expect(joined.locator('#delete')).to_have_attribute('title', locked_door)
        expect(joined.locator('#editor-note')).to_have_attribute('aria-live', 'polite')
        joined.focus('#delete')
        joined.keyboard.press('Enter')
        expect(joined.locator('#editor-note')).to_have_text(locked_door)
        expect(joined.locator('#editor-note')).to_be_visible()
        joined.locator('#editor-note').evaluate(WATCH_NOTE)
        joined.keyboard.press('Enter')
        joined.wait_for_function(REREAD)
        expect(joined.locator('#editor-note')).to_have_text(locked_door)
        stale = joined.evaluate('''() => new Promise((done) => {
            document.getElementById('delete').click();
            woodworkingPlanner.select(woodworkingPlanner.project.parts.find((p) => p.name === 'Bottom').id);
            requestAnimationFrame(() => requestAnimationFrame(() => done(['editor-note', 'parts-note'].map((id) => document.getElementById(id).textContent))));
        })''')
        assert stale == ['', ''], f'a refusal still on its way landed after picking another piece cleared the notes: {stale}'
        row('Left side').locator('.row-main').click()
        row('Left side').locator('.row-acts .danger').click(force=True)
        expect(joined.locator('#parts-note')).to_have_text(locked_door)
        expect(joined.locator('#parts-note')).to_be_visible()
        expect(joined.locator('#editor-note')).to_be_empty()
        row('Left side').locator('.row-main').focus()
        joined.keyboard.press('Delete')
        expect(joined.locator('#parts-note')).to_have_text(locked_door)
        expect(joined.locator('#parts li')).to_have_count(5)
        joined.fill('#editor [name=width]', '100')
        expect(joined.locator('#width-error')).to_have_text(locked_door)
        assert hinge_open() == 180, f'resizing the frame swung a locked door to {hinge_open()}'
        assert joined.evaluate('woodworkingPlanner.project.parts.find((p) => p.name === "Left side").width') == 244
        joined.fill('#editor [name=width]', '244')
        expect(joined.locator('#width-error')).to_be_empty()
        joined.locator('#editor .choice', has_text='Disc').click()
        expect(joined.locator('#shape-error')).to_have_text(locked_door)
        joined.locator('#shape-error').evaluate(WATCH_NOTE)
        joined.locator('#editor .choice', has_text='Disc').click()
        joined.wait_for_function(REREAD)
        expect(joined.locator('#shape-error')).to_have_text(locked_door)
        expect(joined.locator('#editor [name=shape][value=board]')).to_be_checked()
        assert hinge_open() == 180, f'reshaping the frame swung a locked door to {hinge_open()}'
        row('Door').locator('.row-main').click()
        joined.click('#lock')
        expect(door_card.locator('[data-jf-act=remove]')).not_to_have_attribute('aria-disabled', 'true')
        door_card.locator('[data-jf=count]').fill('0')
        door_card.locator('[data-jf=screwsEach]').fill('-1')
        expect(door_card.locator('.joint-error')).to_have_text('Enter a whole number from 1 to 100. Enter a whole number from 0 to 500.')
        door_card.locator('[data-jf=screwsEach]').fill('6')
        expect(door_card.locator('.joint-error')).to_be_empty()
        expect(door_card.locator('[data-jf=count]')).to_have_value('3')
        expect(door_card.locator('[data-jf=count]')).not_to_have_attribute('aria-invalid', 'true')
        door_card.locator('input[type=number][data-jf=open]').fill('90')
        row('Bottom').locator('.row-main').click()
        joined.fill('#editor [name=x]', '-9982')
        expect(joined.locator('#x-error')).to_contain_text('move Door, joined to it, past')
        assert spots('Bottom') == '[[18,0,0]]', f'a move that takes the open door past the limit moved the bottom: {spots("Bottom")}'
        joined.fill('#editor [name=x]', '18')
        expect(joined.locator('#x-error')).to_be_empty()
        row('Door').locator('.row-main').click()
        door_spot = spots('Door')
        joined.fill('#editor [name=x]', '-10000')
        expect(joined.locator('#x-error')).to_have_text('That would move Door past ±10000 mm.')
        assert spots('Door') == door_spot, f'a move that takes the open door itself past the limit moved it: {spots("Door")}'
        joined.fill('#editor [name=x]', '0')
        expect(joined.locator('#x-error')).to_be_empty()
        door_card.locator('[data-jf-act=close]').click()
        assert hinge_open() == 0
        door_card.locator('[data-jf=hingeType]').select_option('concealed')
        expect(joined.locator('#hardware-rows')).to_contain_text('Concealed hinge')
        frame_id = joined.evaluate('woodworkingPlanner.project.parts.find((p) => p.name === "Left side").id')
        drawn = joined.evaluate('woodworkingPlanner.drawn()')
        frame_knuckles = [piece for piece in drawn['hardware'] if piece['type'] == 'knuckle' and piece['owner'] == frame_id]
        hinges = joined.evaluate('woodworkingPlanner.project.joints.find((j) => j.kind === "hinge").count')
        assert len(frame_knuckles) == hinges, f'a concealed hinge draws no hinge line on the frame: {drawn["hardware"]}'
        assert drawn['hingeLine'] == '0f766e', f'the picked door on a concealed hinge shows no accent hinge line: {drawn["hingeLine"]}'
        door_card.locator('[data-jf=hingeType]').select_option('butt')
        row('Bottom').locator('.row-main').click()
        joined.fill('#editor [name=x]', '-9995')
        expect(joined.locator('#x-error')).to_contain_text('move Left side, joined to it, past')
        assert spots('Bottom') == '[[18,0,0]]', f'an assembly move past the limit moved the bottom: {spots("Bottom")}'
        joined.fill('#editor [name=x]', '18')
        expect(joined.locator('#x-error')).to_be_empty()
        row('Left side').locator('.row-main').click()

        carries = joined.locator('details.joint', has_text='carries Door')
        expect(carries).to_have_attribute('open', '')
        error_ids = joined.evaluate('[...document.querySelectorAll("#joints .joint-error")].map((note) => note.id)')
        assert len(error_ids) == 2 and len(set(error_ids)) == 2 and all(error_ids), f'each joint needs its own error id: {error_ids}'
        carries.locator('[data-jf-act=remove]').click()
        expect(row('Door').locator('.tag')).to_have_count(0)
        expect(joined.locator('#hardware-rows')).not_to_contain_text('hinge')
        joined.keyboard.press('Control+z')
        expect(row('Door').locator('.tag')).to_have_text('Swings on Left side')
        joined.wait_for_timeout(400)
        joined.screenshot(path=str(HERE / 'joints-1280.png'))

        with joined.expect_download() as download:
            joined.click('#save-file')
        saved = HERE / 'joined.json'
        download.value.save_as(saved)
        joined.click('#new-project')
        joined.set_input_files('#file-input', str(saved))
        expect(row('Door').locator('.tag')).to_have_text('Swings on Left side')
        saved.unlink()
        assert joined.evaluate('woodworkingPlanner.project.joints.length') == 2
        newer = HERE / 'newer.json'
        newer.write_text('{"format":"woodworking-planner","version":99,"parts":[]}')
        joined.set_input_files('#file-input', str(newer))
        expect(joined.locator('#file-error')).to_contain_text('newer version')
        newer.unlink()
        joined.click('#starter')
        expect(joined.locator('#file-error')).to_be_hidden()
        joined.evaluate('localStorage.clear()')
        joined.close()

        disc = lambda name, **at: {'name': name, 'shape': 'disc', 'diameter': 400, 'thickness': 18, 'pose': '+x-z+y', **at}
        rounded = json.dumps({'format': 'woodworking-planner', 'version': 3, 'name': 'Round pieces', 'joints': [], 'parts': [
            board('Side', 1000, 244, '+y+z+x'), disc('Corner disc', x=18, y=300, z=200), disc('Rim disc', x=18, y=600),
            {'name': 'Block', 'length': 50, 'width': 50, 'thickness': 50, 'pose': '+x-z+y', 'x': 18, 'y': 600}]})
        outlined = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        outlined.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        outlined.on('pageerror', lambda e: errors.append(str(e)))
        outlined.goto(URL)
        outlined.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(rounded)})')
        outlined.reload()
        expect(outlined.locator('#parts li')).to_have_count(4)
        expect(outlined.locator('.warn')).to_have_count(0)
        outlined.locator('#parts li').first.locator('.row-main').click()
        outlined.click('#joint-add-open')
        expect(outlined.locator('#joint-other option')).to_have_text(['Rim disc', 'Block'])
        outlined.click('#joint-add-cancel')
        outlined.locator('#parts li').nth(1).locator('.row-main').click()
        expect(outlined.locator('#joints-none')).to_be_visible()
        expect(outlined.locator('#joint-add-open')).to_be_hidden()
        outlined.locator('#parts li').nth(3).locator('.row-main').click()
        outlined.fill('#editor [name=x]', '60')
        expect(outlined.locator('#parts li').nth(3)).to_contain_text('Overlaps')
        expect(outlined.locator('#parts li').nth(2)).to_contain_text('Overlaps')
        outlined.evaluate('localStorage.clear()')
        outlined.close()

        piece = lambda name, length, width, pose, thickness=18, **at: {'name': name, 'length': length, 'width': width, 'thickness': thickness, 'pose': pose, **at}
        frame = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Frame and door', 'joints': [], 'parts': [
            piece('Stile', 600, 60, '+y-x+z'), piece('Rail', 400, 60, '+x+y+z', x=60), piece('Top rail', 400, 60, '+x+y+z', x=60, y=540),
            piece('Far rail', 400, 60, '+x+y+z', x=460),
            piece('Side', 1000, 244, '+y+z+x', x=2000), piece('Door', 800, 400, '+y-x+z', x=2000, z=244),
            piece('Wall', 82, 100, '+x+y+z', thickness=456, x=1900, z=244)]})
        def frame_page(width, scheme='light'):
            page = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900 if width > 720 else 800}, color_scheme=scheme)
            page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(URL)
            page.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(frame)})')
            page.reload()
            expect(page.locator('#parts li')).to_have_count(7)
            return page
        framed = frame_page(1280)
        pick = lambda page, name: page.locator('#parts li').filter(has=page.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.row-main').click()
        door_joint = lambda key: framed.evaluate(f'woodworkingPlanner.project.joints.find((j) => j.kind === "hinge").{key}')

        pick(framed, 'Rail')
        framed.click('#joint-add-open')
        groups = framed.evaluate('[...document.querySelectorAll("#joint-kind optgroup")].map((g) => [g.label, [...g.children].map((o) => o.textContent)])')
        assert groups == [['Fixings', ['Screws', 'Nails', 'Pocket screws', 'Shelf pins', 'Glue', 'Rests on (no fixing)']], ['Plates and brackets', ['Angle bracket', 'Mending plate', 'Corner plate']], ['Cut joints', ['Dado', 'Mortise and tenon', 'Dowels']], ['Moving', ['Hinge', 'Drawer runners', 'Magnetic catch']]], groups
        expect(framed.locator('#joint-kind')).to_have_value('screws')
        framed.select_option('#joint-kind', 'pocketScrews')
        framed.select_option('#joint-other', label='Stile')
        expect(framed.locator('#joint-add-note')).to_have_text('Pockets are drilled in Rail; the screws go into Stile.')
        framed.click('#joint-add-ok')
        card = framed.locator('details.joint[open]')
        expect(card.locator('.jn')).to_have_text('Pocket screws · into Stile')
        expect(card.locator('summary .dim')).to_have_text('2 × 4 × 32 · pockets on back')
        expect(card.locator('[data-jf=face] option')).to_have_text(['Back face', 'Front face'])
        expect(card.locator('[data-jf=length]')).to_have_attribute('data-length', '')
        card.locator('[data-jf=length]').fill('90')
        expect(card.locator('.joint-body > .warn')).to_have_text('The pocket screws (90) come out the far side of Stile (60 thick).')
        card.locator('.joint-body > .warn').evaluate('(node) => { window.jointBatches = 0; new MutationObserver(() => jointBatches++).observe(node, { childList: true, characterData: true, subtree: true }); }')
        card.locator('[data-jf=count]').fill('3')
        expect(card.locator('summary .dim')).to_contain_text('3 × 4 × 90')
        card.locator('[data-jf=count]').fill('2')
        expect(card.locator('summary .dim')).to_contain_text('2 × 4 × 90')
        assert framed.evaluate('jointBatches') == 0, 'the joint warning was rewritten though its text stayed the same'
        card.locator('[data-jf-act=suggest]').click()
        card.locator('[data-jf=face]').select_option('+z')
        expect(card.locator('summary .dim')).to_have_text('2 × 4 × 32 · pockets on front')
        expect(framed.locator('#hardware-rows')).to_contain_text('Pocket screw')
        expect(framed.locator('#hardware-rows')).to_contain_text('4 × 32')

        pick(framed, 'Far rail')
        framed.click('#joint-add-open')
        framed.select_option('#joint-kind', 'cornerPlate')
        expect(framed.locator('#joint-add-note')).to_have_text('A corner plate needs two pieces meeting at a right angle with one flat face across both, and these are in line. Use a mending plate instead.')
        expect(framed.locator('#joint-add-ok')).to_be_disabled()
        framed.select_option('#joint-kind', 'mendingPlate')
        framed.click('#joint-add-ok')
        expect(card.locator('.jn')).to_have_text('Mending plate · to Rail')
        misaligned = framed.evaluate(MISALIGNED_JOINT_FIELDS)
        assert misaligned == [], f'at 1280 px the mending plate card has fields in one row at different heights: {misaligned}'
        expect(card.locator('summary .dim')).to_have_text('1 × 80 × 16 · back face')
        expect(card.locator('[data-jf=face] option')).to_have_text(['Back face', 'Bottom face', 'Top face', 'Front face'])
        card.locator('[data-jf=face]').select_option('-y')
        expect(card.locator('summary .dim')).to_have_text('1 × 80 × 16 · bottom face')
        card.locator('[data-jf=glued]').check()
        framed.keyboard.press('Control+z')
        expect(card.locator('[data-jf=glued]')).not_to_be_checked()
        expect(framed.locator('#hardware-rows')).to_contain_text('Mending plate')

        pick(framed, 'Top rail')
        framed.click('#joint-add-open')
        framed.select_option('#joint-kind', 'cornerPlate')
        framed.select_option('#joint-other', label='Stile')
        framed.click('#joint-add-ok')
        expect(card.locator('.jn')).to_have_text('Corner plate · to Stile')
        expect(card.locator('summary .dim')).to_have_text('80 × 80 × 16 · back face')
        rows = framed.evaluate('[...document.querySelectorAll("#hardware-rows tr")].map((tr) => [...tr.children].slice(0, 3).map((td) => td.textContent).join(" | "))')
        assert rows == ['1 × | Mending plate | 80 × 16', '1 × | Corner plate | 80 × 80 × 16', '8 × | Screw | 3.5 × 16', '2 × | Pocket screw | 4 × 32'], rows

        plate = lambda kind, part, to, **size: {'kind': kind, 'part': part, 'to': to, **size, 'screwsEach': 4, 'screwDiameter': 3.5, 'screwLength': 16, 'face': '-z', 'glued': False}
        off_flush = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Off flush', 'parts': [
            piece('Rail', 400, 60, '+x+y+z'), piece('Offset rail', 400, 60, '+x+y+z', x=400, y=5, z=5),
            piece('Stile', 600, 60, '+y-x+z', x=1000), piece('Low rail', 400, 60, '+x+y+z', x=1060, y=5, z=5),
            piece('Panel', 400, 300, '+x-z+y', thickness=9, x=2000), piece('Thick panel', 400, 300, '+x-z+y', thickness=12, x=2400)], 'joints': [
            plate('mendingPlate', 1, 0, count=1, length=80, width=16), plate('cornerPlate', 3, 2, leg=80, width=16),
            {**plate('mendingPlate', 5, 4, count=1, length=80, width=16), 'screwLength': 8, 'face': '+y'}]})
        loose = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        loose.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        loose.on('pageerror', lambda e: errors.append(str(e)))
        loose.goto(URL)
        loose.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(off_flush)})')
        loose.reload()
        expect(loose.locator('#parts li')).to_have_count(6)
        for name, other, needs in [('Offset rail', 'Rail', 'A mending plate needs one flat face running across both pieces'),
                                   ('Low rail', 'Stile', 'A corner plate needs two pieces meeting at a right angle with one flat face across both')]:
            pick(loose, name)
            loose_card = loose.locator('details.joint')
            expect(loose_card).to_have_count(1)
            expect(loose_card.locator('summary .warn')).to_have_text(needs)
            loose_card.locator('summary').click()
            expect(loose_card.locator('.joint-body > .warn')).to_have_text(f'{needs}. Line up a face of {name} with a face of {other} first.')
            expect(loose_card.locator('[data-jf-act=suggest]')).to_be_hidden()
            no_face = loose_card.locator('[data-jf=face]')
            expect(no_face.locator('option')).to_have_text(['No face fits'])
            expect(no_face).to_have_attribute('aria-disabled', 'true')
            expect(no_face).to_have_attribute('title', f'{needs}. Line up a face of {name} with a face of {other} first.')
            loose_card.locator('[data-jf-act=remove]').click()
            expect(loose.locator('details.joint')).to_have_count(0)
        pick(loose, 'Thick panel')
        stale_card = loose.locator('details.joint')
        expect(stale_card.locator('summary .dim')).to_have_text('1 × 80 × 16 · bottom face')
        stale_card.locator('summary').click()
        expect(stale_card.locator('[data-jf=face]')).to_have_value('-y')
        expect(stale_card.locator('[data-jf=face]')).not_to_have_attribute('aria-disabled', 'true')
        stale_card.locator('[data-jf-act=suggest]').click()
        loose.wait_for_function('woodworkingPlanner.project.joints.find((j) => j.kind === "mendingPlate").face === "-y"')
        expect(stale_card.locator('summary .dim')).to_have_text('1 × 80 × 16 · bottom face')
        loose.close()

        inset = json.dumps({'format': 'woodworking-planner', 'version': 3, 'name': 'Inset door', 'parts': [
            piece('Left', 1000, 244, '+y+z+x'), piece('Right', 1000, 244, '+y+z+x', x=418), piece('Door', 800, 400, '+y-x+z', x=18, z=226)], 'joints': [
            {'kind': 'hinge', 'part': 2, 'to': 0, 'hingeType': 'butt', 'edge': '+z', 'open': 90, 'count': 2, 'size': 75, 'screwsEach': 6, 'screwDiameter': 3.5, 'screwLength': 16, 'opensTo': 180}]})
        flush = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        flush.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        flush.on('pageerror', lambda e: errors.append(str(e)))
        flush.goto(URL)
        flush.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(inset)})')
        flush.reload()
        expect(flush.locator('#parts li')).to_have_count(3)
        pick(flush, 'Door')
        flush_card = flush.locator('details.joint')
        expect(flush_card.locator('summary .dim')).to_have_text('2 × butt 75 mm · open 90°')
        expect(flush_card.locator('summary .warn')).to_be_hidden()
        expect(flush.locator('#parts li').filter(has_text='Open past a piece in its way')).to_have_count(0)
        flush_card.locator('summary').click()
        expect(flush_card.locator('[data-jf=stops]')).to_be_checked()
        expect(flush_card.locator('.stop-note')).to_be_empty()
        flush_card.locator('[data-jf-act=close]').click()
        flush_card.locator('input[type=number][data-jf=open]').fill('2')
        flush.wait_for_function('woodworkingPlanner.project.joints[0].open === 2')
        expect(flush.locator('#parts li .warn')).to_have_count(0)
        expect(flush.locator('#parts li').filter(has_text='Overlaps another piece')).to_have_count(0)
        flush_card.locator('[data-jf-act=open-full]').click()
        expect(flush_card.locator('.stop-note')).to_be_empty()
        assert flush.evaluate('woodworkingPlanner.project.joints[0].open') == 180
        flush.evaluate('localStorage.clear()')
        flush.close()

        pick(framed, 'Door')
        framed.click('#joint-add-open')
        framed.select_option('#joint-kind', 'hinge')
        framed.select_option('#joint-other', label='Side')
        framed.click('#joint-add-ok')
        stops = card.locator('[data-jf=stops]')
        expect(stops).to_be_checked()
        expect(card.locator('label.check').filter(has=framed.locator('[data-jf=stops]'))).to_have_text('Stops at the first piece in its way')
        expect(framed.locator('#swing-help')).to_have_text('Drag this piece in the 3D view to swing it; drag the piece it hangs on to move both. It stops at the first piece in its way.')
        stop_note = card.locator('.stop-note')
        expect(stop_note).not_to_have_attribute('aria-live', re.compile('.'))
        expect(stop_note).to_be_empty()
        number = card.locator('input[type=number][data-jf=open]')
        number.fill('150')
        expect(stop_note).to_have_text('Stopped by Wall at 90°. The hinge itself opens to 180°.')
        assert door_joint('open') == 90, door_joint('open')
        expect(number).not_to_have_attribute('aria-invalid', 'true')
        expect(number).to_have_value('150')
        number.press('Tab')
        expect(number).to_have_value('90')
        expect(card.locator('summary .dim')).to_have_text('2 × butt 75 mm · open 90° · stopped')
        expect(framed.locator('#view-sel')).to_have_text('Door · open 90° · stopped by Wall')
        expect(framed.locator('.warn:not(:empty):visible')).to_have_count(0)
        assert framed.evaluate('getComputedStyle(document.querySelector(".stop-note")).color') == framed.evaluate('getComputedStyle(document.querySelector("#swing-help")).color'), 'the stop note should be muted, not red'
        card.locator('[data-jf-act=close]').click()
        expect(stop_note).to_be_empty()
        expect(framed.locator('#view-sel')).to_have_text('Door · closed')
        card.locator('[data-jf-act=open-full]').click()
        assert door_joint('open') == 90
        expect(stop_note).to_have_text('Stopped by Wall at 90°. The hinge itself opens to 180°.')
        framed.locator('#view-note').evaluate(WATCH_NOTE)
        card.locator('[data-jf-act=open-full]').click()
        framed.wait_for_function(REREAD)
        expect(framed.locator('#view-note')).to_have_text('Door stopped by Wall at 90°.')
        card.locator('[data-jf-act=close]').click()
        slider = card.locator('input[type=range][data-jf=open]')
        expect(slider).to_have_attribute('max', '180')
        slider.fill('120')
        expect(slider).to_have_value('90')
        assert door_joint('open') == 90
        framed.wait_for_timeout(300)
        framed.screenshot(path=str(HERE / 'stop-1280.png'))
        stops.uncheck()
        expect(stop_note).to_be_empty()
        expect(framed.locator('#swing-help')).to_contain_text('The swing is not checked against other pieces')
        card.locator('[data-jf-act=open-full]').click()
        assert door_joint('open') == 180
        stops.check()
        assert door_joint('open') == 180, 'ticking the stop must not move the door by itself'
        expect(card.locator('.joint-body > .warn')).to_have_text('Door is open 180°, past Wall at 90°. Close it to 90° or move Wall.')
        expect(framed.locator('#parts li').filter(has_text='Open past a piece in its way').locator('.nm')).to_have_text(['Side', 'Door'])
        card.locator('[data-jf-act=close]').click()
        expect(card.locator('.joint-body > .warn')).to_be_empty()

        with framed.expect_download() as download:
            framed.click('#save-file')
        saved = HERE / 'framed.json'
        download.value.save_as(saved)
        assert json.loads(saved.read_text())['version'] == 17
        framed.click('#new-project')
        framed.set_input_files('#file-input', str(saved))
        saved.unlink()
        framed.wait_for_function('woodworkingPlanner.project.joints.map((j) => j.kind).join() === "pocketScrews,mendingPlate,cornerPlate,hinge"')
        framed.evaluate('localStorage.clear()')
        framed.close()

        for scheme in ['light', 'dark']:
            wide = frame_page(1280, scheme)
            pick(wide, 'Top rail')
            wide.click('#joint-add-open')
            wide.select_option('#joint-kind', 'cornerPlate')
            wide.click('#joint-add-ok')
            pick(wide, 'Door')
            wide.click('#joint-add-open')
            wide.select_option('#joint-kind', 'hinge')
            wide.click('#joint-add-ok')
            wide.locator('details.joint[open] [data-jf-act=open-full]').click()
            wide.wait_for_timeout(400)
            wide.screenshot(path=str(HERE / f'stop-1280-{scheme}.png'))
            wide.evaluate('localStorage.clear()')
            wide.close()
            for width in [360, 320]:
                phone = frame_page(width, scheme)
                pick(phone, 'Rail')
                phone.click('.tabs [data-tab=edit]')
                phone.click('#joint-add-open')
                phone.select_option('#joint-kind', 'mendingPlate')
                phone.select_option('#joint-other', label='Far rail')
                phone.click('#joint-add-ok')
                assert phone.evaluate('document.documentElement.scrollWidth') <= width, f'the mending plate card scrolls sideways at {width}'
                misaligned = phone.evaluate(MISALIGNED_JOINT_FIELDS)
                assert misaligned == [], f'at {width} px the mending plate card has fields in one row at different heights: {misaligned}'
                phone.locator('details.joint[open]').screenshot(path=str(HERE / f'plate-{width}-{scheme}.png'))
                phone.click('.tabs [data-tab=parts]')
                pick(phone, 'Door')
                phone.click('.tabs [data-tab=edit]')
                phone.click('#joint-add-open')
                phone.select_option('#joint-kind', 'hinge')
                phone.click('#joint-add-ok')
                phone.locator('details.joint[open] [data-jf-act=open-full]').click()
                expect(phone.locator('details.joint[open] .stop-note')).to_have_text('Stopped by Wall at 90°. The hinge itself opens to 180°.')
                assert phone.evaluate('document.documentElement.scrollWidth') <= width, f'the hinge card scrolls sideways at {width}'
                tall = phone.evaluate('Math.min(...[...document.querySelectorAll("details.joint[open] label.check")].map((l) => l.getBoundingClientRect().height))')
                assert tall >= 18, f'tick boxes in the hinge card are too small to tap: {tall}'
                phone.locator('details.joint[open]').screenshot(path=str(HERE / f'stop-{width}-{scheme}.png'))
                phone.evaluate('localStorage.clear()')
                phone.close()

        butt_kinds = ['screws', 'nails', 'pocketScrews', 'shelfPins', 'glue', 'rests', 'bracket', 'dado', 'tenon', 'dowels']
        every_kind = [(f'{kind} rail', kind, f'{kind} leg') for kind in butt_kinds] + [
            ('Far rail', 'mendingPlate', 'Rail'), ('Top rail', 'cornerPlate', 'Stile'), ('Door', 'hinge', 'Side'), ('Drawer', 'runner', 'Drawer shelf'),
            ('Catch post', 'magnet', 'Arm')]
        every_parts = json.loads(frame)['parts'] + [
            part for at, kind in enumerate(butt_kinds, 5) for part in (
                piece(f'{kind} leg', 700, 45, '+y+z+x', thickness=45, z=at * 200),
                piece(f'{kind} rail', 600, 80, '+x+y+z', thickness=24, x=45, y=600, z=at * 200 + 10))] + [
            piece('Drawer shelf', 508, 340, '+x-z+y', x=2000), piece('Drawer', 446, 330, '+x-z+y', thickness=12, x=2031, y=18),
            piece('Arm post', 600, 45, '+y+z+x', thickness=45, x=3000), piece('Arm', 300, 45, '+x+y+z', x=3045, y=500),
            piece('Catch post', 600, 45, '+y+z+x', thickness=45, x=3345)]
        arm_hinge = {'kind': 'hinge', 'part': len(every_parts) - 2, 'to': len(every_parts) - 3, 'hingeType': 'butt', 'edge': '+z', 'open': 0,
                     'count': 2, 'size': 50, 'screwsEach': 4, 'screwDiameter': 3.5, 'screwLength': 16, 'opensTo': 180}
        every_part = json.dumps({**json.loads(frame), 'name': 'Every joint', 'parts': every_parts, 'joints': [arm_hinge]})
        JOIN_EVERY_KIND = f'''Promise.all([import("./src/joints.js"), import("./src/project.js")]).then(([{{ joinParts }}, {{ serialize }}]) => {{
            const id = (name) => woodworkingPlanner.project.parts.find((part) => part.name === name).id;
            let project = woodworkingPlanner.project;
            for (const [picked, kind, other] of {json.dumps(every_kind)}) {{
                const result = joinParts(project, kind, id(picked), id(other));
                if (result.error) return `${{kind}}: ${{result.error}}`;
                project = result.project;
            }}
            return serialize(project);
        }})'''
        def stored_page(width, text):
            page = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900 if width > 720 else 800})
            page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(URL)
            page.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(text)})')
            page.reload()
            expect(page.locator('#parts li')).to_have_count(len(json.loads(text)['parts']))
            return page
        joining = stored_page(1280, every_part)
        every_joint = joining.evaluate(JOIN_EVERY_KIND)
        joining.evaluate('localStorage.clear()')
        joining.close()
        assert every_joint.startswith('{'), f'a joint kind could not be added for the alignment check: {every_joint}'
        for width in [1280, 360, 320]:
            aligned = stored_page(width, every_joint)
            uneven = []
            for picked, kind, _ in every_kind:
                if width < 1280:
                    aligned.click('.tabs [data-tab=parts]')
                pick(aligned, picked)
                if width < 1280:
                    aligned.click('.tabs [data-tab=edit]')
                card = aligned.locator('#joints details.joint')
                expect(card).to_have_count(1)
                if card.get_attribute('open') is None:
                    card.locator('summary').click()
                expect(card).to_have_attribute('open', '')
                assert kind in ('glue', 'rests') or card.locator('.joint-body :is(.trio, .duo) :is(input, select)').count(), f'the {kind} card shows no row of fields'
                uneven += [[kind, row] for row in aligned.evaluate(MISALIGNED_JOINT_FIELDS)]
            assert uneven == [], f'at {width} px these joint cards have fields in one row at different heights: {uneven}'
            aligned.evaluate('localStorage.clear()')
            aligned.close()

        catch_cabinet = json.dumps({'format': 'woodworking-planner', 'version': 12, 'name': 'Catch cabinet', 'parts': [
            piece('Left side', 1000, 244, '+y+z+x'), piece('Right side', 1000, 244, '+y+z+x', x=382), piece('Door', 800, 400, '+y-x+z', z=244)], 'joints': [
            {'kind': 'hinge', 'part': 2, 'to': 0, 'hingeType': 'butt', 'edge': '-x', 'open': 0, 'count': 2, 'size': 75, 'screwsEach': 6,
             'screwDiameter': 3.5, 'screwLength': 16, 'opensTo': 180, 'stops': True}]})
        held = stored_page(1280, catch_cabinet)
        held_row = lambda name: held.locator('#parts li').filter(has=held.locator('.nm', has_text=re.compile(f'^{name}$')))
        door_open = lambda: held.evaluate('woodworkingPlanner.project.joints.find((j) => j.kind === "hinge").open')
        def unfold(card):
            if card.get_attribute('open') is None:
                card.locator('summary').click()
            expect(card).to_have_attribute('open', '')
        pick(held, 'Door')
        held.click('#joint-add-open')
        held.select_option('#joint-kind', 'magnet')
        held.select_option('#joint-other', label='Right side')
        expect(held.locator('#joint-add-note')).to_have_text('The magnet goes on Right side and holds Door shut when it closes.')
        held.click('#joint-add-ok')
        catch_card = held.locator('#joints details.joint').filter(has=held.locator('summary .jn', has_text='Magnetic catch'))
        hinge_card = held.locator('#joints details.joint').filter(has=held.locator('summary .jn', has_text='Hinge'))
        expect(catch_card.locator('summary .jn')).to_have_text('Magnetic catch · on Right side')
        expect(catch_card.locator('summary .dim')).to_have_text('1 × 3 kg')
        expect(catch_card.locator('[data-live]')).to_have_text('Holding: Door is closed.')
        expect(catch_card.locator('[data-jf=force]')).to_have_value('3')
        catch_rows = held.evaluate('[...document.querySelectorAll("#hardware-rows tr")].map((tr) => [...tr.children].slice(0, 3).map((td) => td.textContent).join(" | "))')
        assert '1 × | Magnetic catch | 3 kg' in catch_rows and '2 × | Screw | 3 × 12' in catch_rows, catch_rows
        expect(held.locator('#parts li .warn')).to_have_count(0)
        expect(held_row('Door').locator('.tag')).to_have_text('Swings on Left side')
        unfold(hinge_card)
        hinge_card.locator('input[type=number][data-jf=open]').fill('40')
        held.wait_for_function('woodworkingPlanner.project.joints.find((j) => j.kind === "hinge").open === 40')
        expect(catch_card.locator('[data-live]')).to_have_text('Not holding: Door is open 40°.')
        hinge_card.locator('[data-jf-act=open-full]').click()
        assert door_open() == 180, f'the catch kept the door from swinging fully open: {door_open()}'
        expect(hinge_card.locator('.joint-body > .warn')).to_be_empty()
        expect(held.locator('#view-sel')).to_have_text('Door · open 180°')
        expect(held.locator('#parts li .warn')).to_have_count(0)
        hinge_card.locator('[data-jf-act=close]').click()
        assert door_open() == 0
        pick(held, 'Right side')
        expect(held.locator('#joints details.joint summary .jn')).to_have_text(['Magnetic catch · holds Door shut'])
        held.click('#use')
        held_force = held.locator('#joints [data-jf=force]')
        expect(held_force).to_have_attribute('aria-disabled', 'true')
        expect(held_force).to_have_attribute('title', 'Use mode is on. Turn Use off to change this joint.')
        held.click('#use')
        pick(held, 'Door')
        unfold(hinge_card)
        hinge_card.locator('[data-jf-act=remove]').click()
        expect(held.locator('#parts li').filter(has_text='Catch needs a hinged piece').locator('.nm')).to_have_text(['Right side', 'Door'])
        held.evaluate('localStorage.clear()')
        held.close()

        drawer_slot = json.dumps({'format': 'woodworking-planner', 'version': 9, 'name': 'Drawer slot', 'joints': [], 'parts': [
            piece('Shelf', 508, 340, '+x-z+y'), piece('Tray', 446, 330, '+x-z+y', thickness=12, x=31, y=18, z=10),
            piece('Batten left', 340, 45, '+z-y+x', y=18), piece('Batten right', 340, 45, '+z-y+x', x=490, y=18),
            piece('Post', 100, 100, '+x-z+y', thickness=50, x=200, y=18, z=500)]})
        slid = stored_page(1280, drawer_slot)
        slid_row = lambda name: slid.locator('#parts li').filter(has=slid.locator('.nm', has_text=re.compile(f'^{name}$')))
        pulled = lambda: slid.evaluate('woodworkingPlanner.project.joints.find((j) => j.kind === "runner").open')
        tray_at = lambda: slid.evaluate('JSON.stringify(woodworkingPlanner.project.parts.find((p) => p.name === "Tray"))')
        pick(slid, 'Tray')
        slid.click('#joint-add-open')
        slid.select_option('#joint-kind', 'runner')
        slid.select_option('#joint-other', label='Shelf')
        expect(slid.locator('#joint-add-note')).to_have_text('Tray will slide out of Shelf on a pair of runners.')
        slid.click('#joint-add-ok')
        runner_card = slid.locator('details.joint[open]')
        expect(runner_card.locator('summary')).to_contain_text('Drawer runners · slides in Shelf')
        expect(runner_card.locator('summary')).to_contain_text('300 mm full extension · 45 kg · pushed in')
        expect(slid_row('Tray').locator('.tag')).to_have_text('Slides in Shelf')
        expect(slid_row('Tray').locator('.warn')).to_have_count(0)
        expect(slid.locator('#view-hint')).to_contain_text('pull it out on its runners')
        expect(slid.locator('#swing-help')).to_contain_text('pull it out on its runners')
        expect(slid.locator('#hardware-rows')).to_contain_text('Full-extension drawer runner')
        expect(runner_card.locator('[data-jf=direction] option')).to_have_text(['Front', 'Back', 'Right', 'Left'])
        runner_card.locator('[data-jf-act=open-full]').click()
        expect(runner_card.locator('.stop-note')).to_have_text('Stopped by Post at 160 mm. The runners themselves pull out 300 mm.')
        runner_slider = runner_card.locator('input[data-jf=open][type=range]')
        expect(runner_slider).to_have_attribute('aria-label', 'Pulled out (mm)')
        expect(runner_slider).to_have_attribute('aria-valuetext', '160 mm')
        expect(slid.locator('#view-sel')).to_contain_text('pulled out 160 mm · stopped by Post')
        expect(slid_row('Tray').locator('.tag')).to_have_text('Slides in Shelf · out 160 mm')
        runner_card.locator('input[data-jf=open]:not([type=range])').fill('400')
        expect(runner_card.locator('.joint-error')).to_contain_text('up to how far the runners pull out')
        assert pulled() == 160
        runner_card.locator('[data-jf-act=close]').click()
        assert pulled() == 0
        before_drag = tray_at()
        slid_canvas = laid_out_box(slid.locator('#viewport canvas'))
        def slid_spot():
            for fy in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]:
                for fx in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]:
                    x, y = slid_canvas['x'] + slid_canvas['width'] * fx, slid_canvas['y'] + slid_canvas['height'] * fy
                    slid.mouse.move(x, y)
                    if slid.evaluate('document.querySelector("#viewport canvas").style.cursor') == 'grab':
                        return x, y
            raise AssertionError('the picked tray is nowhere in the 3D view')
        for dy in [150, -150]:
            spot = slid_spot()
            slid.mouse.down()
            slid.mouse.move(spot[0], spot[1] + dy, steps=10)
            slid.mouse.up()
            if pulled():
                break
        out = pulled()
        assert 0 < out <= 160 and out % 10 == 0, f'dragging the tray did not pull it out in 10 mm steps, short of the post: {out}'
        assert tray_at() == before_drag, 'pulling a tray out must not move where it is kept'
        slid.keyboard.press('Control+z')
        assert pulled() == 0, f'one undo should push the whole pull back in: {pulled()}'
        runner_card.locator('input[data-jf=open]:not([type=range])').fill('100')
        expect(runner_slider).to_have_attribute('aria-valuetext', '100 mm')
        slid.click('#lock')
        locked_tray = 'That would slide Tray, which is locked. Unlock Tray first.'
        remove_runners = runner_card.locator('[data-jf-act=remove]')
        expect(remove_runners).to_have_attribute('title', locked_tray)
        remove_runners.focus()
        slid.keyboard.press('Enter')
        expect(runner_card.locator('.joint-error')).to_have_text(locked_tray)
        assert pulled() == 100 and slid.evaluate('woodworkingPlanner.project.joints.length') == 1, 'Remove joint took the runners off a locked pulled-out tray'
        pick(slid, 'Shelf')
        expect(slid.locator('#delete')).to_have_attribute('title', locked_tray)
        slid.evaluate('localStorage.clear()')
        slid.close()

        boxed_slot = json.dumps({**json.loads(drawer_slot), 'name': 'Boxed slot', 'parts': json.loads(drawer_slot)['parts'][:4] + [
            piece('TSTAK box', 440, 300, '+x-z+y', thickness=180, x=34, y=30, z=20, species='walnut'),
            piece('Lip', 446, 100, '+x+y+z', thickness=20, x=31, y=150, z=500)]})
        boxed = stored_page(1280, boxed_slot)
        boxed_row = lambda name: boxed.locator('#parts li').filter(has=boxed.locator('.nm', has_text=re.compile(f'^{name}$')))
        box_id = boxed.evaluate('woodworkingPlanner.project.parts.find((p) => p.name === "TSTAK box").id')
        is_reference = lambda: boxed.evaluate('woodworkingPlanner.project.parts.find((p) => p.name === "TSTAK box").reference')
        drawn_box = lambda: next(each for each in boxed.evaluate('woodworkingPlanner.drawn().pieces') if each['id'] == box_id)
        expect(boxed.locator('#cut-rows')).to_contain_text('TSTAK box')
        expect(boxed.locator('#totals')).to_contain_text('6 boards')
        expect(boxed.locator('#viewport canvas')).to_have_attribute('aria-label', re.compile(r'^Boxed slot: 6 boards, '))
        assert drawn_box() == {'id': box_id, 'seeThrough': False, 'grain': True}, drawn_box()
        pick(boxed, 'TSTAK box')
        reference = boxed.locator('#reference')
        expect(reference).to_have_attribute('aria-pressed', 'false')
        expect(boxed.locator('#reference-note')).to_be_hidden()
        expect(boxed.locator('#grain-box')).to_be_visible()
        expect(boxed.locator('#cut-from')).to_contain_text('Cut from')
        reference.click()
        expect(reference).to_have_attribute('aria-pressed', 'true')
        assert is_reference() is True
        expect(boxed.locator('#reference-note')).to_be_visible()
        expect(boxed_row('TSTAK box').locator('.tag')).to_have_text('Reference')
        expect(boxed.locator('#cut-rows')).not_to_contain_text('TSTAK box')
        expect(boxed.locator('#totals')).to_contain_text('5 boards')
        expect(boxed.locator('#viewport canvas')).to_have_attribute('aria-label', re.compile(r'^Boxed slot: 5 boards and 1 reference piece, '))
        expect(boxed.locator('#cut-from')).to_have_text('Not cut: left out of the cut list and the cutting plan.')
        expect(boxed.locator('#grain-box')).to_be_hidden()
        assert drawn_box() == {'id': box_id, 'seeThrough': True, 'grain': False}, drawn_box()
        assert boxed_row('TSTAK box').locator('svg.sil.reference').count() == 1, 'the reference row keeps its wood outline'
        reference.focus()
        boxed.keyboard.press('Space')
        expect(reference).to_have_attribute('aria-pressed', 'false')
        expect(reference).to_be_focused()
        expect(boxed.locator('#cut-rows')).to_contain_text('TSTAK box')
        boxed.keyboard.press('Enter')
        expect(reference).to_have_attribute('aria-pressed', 'true')
        expect(reference).to_be_focused()
        boxed.keyboard.press('Control+z')
        assert is_reference() is False, 'undo should untick Reference only'
        boxed.keyboard.press('Control+Shift+z')
        assert is_reference() is True, 'redo should tick Reference only again'
        expect(boxed_row('TSTAK box').locator('.warn')).to_have_count(0)

        pick(boxed, 'Tray')
        boxed.click('#joint-add-open')
        boxed.select_option('#joint-kind', 'runner')
        boxed.select_option('#joint-other', label='Shelf')
        boxed.click('#joint-add-ok')
        pick(boxed, 'TSTAK box')
        boxed.click('#joint-add-open')
        boxed.select_option('#joint-kind', 'rests')
        boxed.select_option('#joint-other', label='Tray')
        expect(boxed.locator('#joint-add-note')).to_have_text('TSTAK box will rest on Tray, unfixed, and move with it.')
        boxed.click('#joint-add-cancel')
        pick(boxed, 'Tray')
        boxed.click('#joint-add-open')
        boxed.select_option('#joint-kind', 'rests')
        boxed.select_option('#joint-other', label='TSTAK box')
        expect(boxed.locator('#joint-add-note')).to_have_text('TSTAK box will rest on Tray, unfixed, and move with it.')
        boxed.click('#joint-add-ok')
        expect(boxed.locator('details.joint[open] summary .jn')).to_have_text('Carries TSTAK box')
        rests_pair = boxed.evaluate('(({ part, to }) => [part, to])(woodworkingPlanner.project.joints.find((joint) => joint.kind === "rests"))')
        assert rests_pair == [box_id, boxed.evaluate('woodworkingPlanner.project.parts.find((p) => p.name === "Tray").id')], rests_pair
        pick(boxed, 'TSTAK box')
        rests_card = boxed.locator('#joints details.joint')
        expect(rests_card).to_have_count(1)
        if rests_card.get_attribute('open') is None:
            rests_card.locator('summary').click()
        expect(rests_card.locator('summary')).to_have_text('Rests on Tray')
        expect(rests_card.locator('.joint-body > .help')).to_have_text('Nothing to set and nothing to buy. The two pieces move as one, so whatever rests on a drawer slides out with it.')
        expect(boxed_row('TSTAK box').locator('.tag')).to_have_text('Reference · Joined to Tray')
        expect(boxed.locator('#hardware-rows')).not_to_contain_text('glue')
        expect(boxed.locator('#hardware-rows tr')).to_have_count(2)
        box_front = lambda: boxed.evaluate(f'import("./src/joints.js").then(({{ worldBounds }}) => worldBounds(woodworkingPlanner.project, "{box_id}").max.z)')
        assert box_front() == 320, box_front()
        pick(boxed, 'Tray')
        expect(boxed.locator('#joints details.joint summary .jn')).to_have_text(['Drawer runners · slides in Shelf', 'Carries TSTAK box'])
        tray_card = boxed.locator('#joints details.joint').first
        if tray_card.get_attribute('open') is None:
            tray_card.locator('summary').click()
        tray_card.locator('[data-jf-act=open-full]').click()
        expect(tray_card.locator('.stop-note')).to_have_text('Stopped by Lip at 180 mm. The runners themselves pull out 300 mm.')
        assert box_front() == 500, f'the box resting on the tray did not slide out with it: {box_front()}'
        expect(boxed.locator('#parts li .warn')).to_have_count(0)
        boxed.wait_for_timeout(300)
        boxed.screenshot(path=str(HERE / 'reference-1280.png'))
        tray_card.locator('[data-jf-act=close]').click()
        assert box_front() == 320
        expect(tray_card.locator('summary .dim')).to_have_text('300 mm full extension · 45 kg · pushed in')
        expect(boxed.locator('#hardware-rows')).to_contain_text('300 · 45 kg')
        expect(boxed.locator('#totals')).not_to_contain_text('stored')

        pick(boxed, 'TSTAK box')
        box_weight = boxed.locator('#editor [name=weight]')
        box_kg = lambda: boxed.evaluate('woodworkingPlanner.project.parts.find((p) => p.name === "TSTAK box").weight')
        expect(boxed.locator('#weight-box')).to_be_visible()
        expect(boxed.locator('#weight-box label')).to_have_text('Weight (kg)')
        expect(box_weight).to_have_value('')
        expect(box_weight).to_have_attribute('aria-describedby', 'weight-help')
        expect(boxed.locator('#weight-help')).to_have_text('Counts towards the load on drawer runners it moves with. Leave it empty if you don’t know it.')
        box_weight.fill('0')
        expect(boxed.locator('#weight-error')).to_have_text('Enter a weight above 0, up to 1000 kg, or leave it empty if you don’t know it.')
        expect(box_weight).to_have_attribute('aria-describedby', 'weight-error weight-help')
        assert box_kg() is None
        box_weight.fill('30')
        expect(boxed.locator('#weight-error')).to_be_empty()
        expect(box_weight).to_have_attribute('aria-describedby', 'weight-help')
        assert box_kg() == 30, box_kg()
        expect(boxed.locator('#totals')).to_contain_text('≈ 30.0 kg stored')
        expect(boxed.locator('#totals')).to_contain_text('5 boards')

        pick(boxed, 'Tray')
        tray_card = boxed.locator('#joints details.joint').first
        if tray_card.get_attribute('open') is None:
            tray_card.locator('summary').click()
        tray_load = tray_card.locator('[data-jf=load]')
        expect(tray_card.locator('label:has([data-jf=load])')).to_contain_text('Load rating (kg)')
        expect(tray_load).to_have_value('45')
        expect(tray_card.locator('.help[data-live]')).to_have_text('Rated per pair. Tray and what moves with it weigh 30.9 kg.')
        load_help_id = tray_card.locator('.help[data-live]').get_attribute('id')
        assert load_help_id, 'the live load line needs an id for aria-describedby'
        expect(tray_load).to_have_attribute('aria-describedby', load_help_id)
        tray_load.fill('heavy')
        expect(tray_card.locator('.joint-error')).to_have_text('Enter a load rating above 0, up to 1000 kg.')
        expect(tray_load).to_have_attribute('aria-describedby', f"{tray_card.locator('.joint-error').get_attribute('id')} {load_help_id}")
        tray_load.fill('25')
        expect(tray_card.locator('.joint-error')).to_be_empty()
        expect(tray_load).to_have_attribute('aria-describedby', load_help_id)
        expect(tray_card.locator('.joint-body > .warn')).to_have_text('Tray carries 30.9 kg; its runners are rated 25 kg.')
        expect(tray_card.locator('summary .warn')).to_have_text('Tray carries 30.9 kg')
        expect(tray_card.locator('summary .dim')).to_have_text('300 mm full extension · 25 kg · pushed in')
        expect(boxed_row('Tray').locator('.warn')).to_have_text('Runners overloaded')
        expect(boxed_row('Shelf').locator('.warn')).to_have_text('Runners overloaded')
        expect(boxed.locator('#hardware-rows')).to_contain_text('300 · 25 kg')
        expect(tray_card.locator('[data-jf-act=suggest]')).to_be_hidden()
        boxed.select_option('#units', 'in16')
        tray_card = boxed.locator('#joints details.joint').first
        if tray_card.get_attribute('open') is None:
            tray_card.locator('summary').click()
        expect(tray_card.locator('label:has([data-jf=load])')).to_contain_text('Load rating (lb)')
        expect(tray_card.locator('[data-jf=load]')).to_have_value('55.1')
        expect(tray_card.locator('.joint-body > .warn')).to_have_text('Tray carries 68.1 lb; its runners are rated 55.1 lb.')
        expect(boxed.locator('#totals')).to_contain_text('≈ 66.1 lb stored')
        tray_card.locator('[data-jf=load]').fill('heavy')
        expect(tray_card.locator('.joint-error')).to_have_text('Enter a load rating above 0, up to 2204.6 lb.')
        tray_card.locator('[data-jf=load]').fill('55.1')
        boxed.select_option('#units', 'mm')
        pick(boxed, 'TSTAK box')
        box_weight.fill('30.3')
        pick(boxed, 'Tray')
        tray_card = boxed.locator('#joints details.joint').first
        if tray_card.get_attribute('open') is None:
            tray_card.locator('summary').click()
        tray_card.locator('[data-jf=load]').fill('31.2')
        expect(tray_card.locator('.joint-body > .warn')).to_have_text('Tray carries 31.3 kg; its runners are rated 31.2 kg.')
        expect(tray_card.locator('.help[data-live]')).to_have_text('Rated per pair. Tray and what moves with it weigh 31.3 kg.')
        pick(boxed, 'TSTAK box')
        box_weight.fill('')
        assert box_kg() is None
        expect(boxed_row('Tray').locator('.warn')).to_have_count(0)
        pick(boxed, 'Tray')
        tray_card = boxed.locator('#joints details.joint').first
        if tray_card.get_attribute('open') is None:
            tray_card.locator('summary').click()
        tray_card.locator('[data-jf=load]').fill('0.5')
        expect(tray_card.locator('.joint-body > .warn')).to_have_text('Tray carries 0.9 kg; its runners are rated 0.5 kg (TSTAK box has no weight set).')
        tray_card.locator('[data-jf=load]').fill('45')
        expect(boxed_row('Tray').locator('.warn')).to_have_count(0)

        pick(boxed, 'TSTAK box')
        reference.click()
        expect(boxed.locator('#weight-box')).to_be_hidden()
        expect(boxed.locator('#cut-rows')).to_contain_text('TSTAK box')
        expect(boxed_row('TSTAK box').locator('.tag')).to_have_text('Joined to Tray')
        boxed.evaluate('localStorage.clear()')
        boxed.close()

        loose_shelf = json.dumps({'format': 'woodworking-planner', 'version': 15, 'name': 'Loose shelf', 'joints': [], 'parts': [
            piece('Side left', 900, 340, '+y+z+x'), piece('Side right', 900, 340, '+y+z+x', x=526),
            piece('Shelf', 508, 340, '+x-z+y', x=18, y=400), piece('Batten left', 340, 45, '+z-y+x', x=18, y=418), piece('Batten right', 340, 45, '+z-y+x', x=508, y=418),
            piece('Tray', 446, 330, '+x-z+y', thickness=12, x=49, y=418, z=10),
            piece('TSTAK box', 440, 320, '+x-z+y', thickness=180, x=52, y=430, z=10, reference=True, weight=30)]})
        joiner = stored_page(1280, loose_shelf)
        loose_shelf = joiner.evaluate('''async () => {
            const { joinParts } = await import('./src/joints.js');
            const { serialize } = await import('./src/project.js');
            let { project } = woodworkingPlanner;
            const id = (name) => project.parts.find((part) => part.name === name).id;
            for (const [part, kind, to] of [['Shelf', 'shelfPins', 'Side left'], ['Shelf', 'shelfPins', 'Side right'], ['Batten left', 'screws', 'Shelf'], ['Batten right', 'screws', 'Shelf'], ['Tray', 'runner', 'Shelf'], ['TSTAK box', 'rests', 'Tray']]) {
                project = joinParts(project, kind, id(part), id(to)).project;
            }
            return serialize(project);
        }''')
        joiner.evaluate('localStorage.clear()')
        joiner.close()
        tips_at = 'Shelf only sits on its pins, so pulling Tray out more than %s tips it'
        for width in [1280, 360]:
            loose = stored_page(width, loose_shelf)
            loose_row = lambda name: loose.locator('#parts li').filter(has=loose.locator('.nm', has_text=re.compile(f'^{name}$')))
            warned_rows = lambda: loose.evaluate('[...document.querySelectorAll("#parts li")].filter((row) => row.querySelector(".warn")).map((row) => [row.querySelector(".nm").textContent, row.querySelector(".warn").textContent])')
            show_tab = lambda name: width == 360 and loose.click(f'.tabs [data-tab={name}]')
            show_tab('parts')
            assert warned_rows() == [['Shelf', 'Drawer can tip its shelf'], ['Tray', 'Drawer can tip its shelf']], warned_rows()
            loose.locator('#parts').screenshot(path=str(HERE / f'tip-parts-{width}.png'))
            pick(loose, 'Tray')
            show_tab('edit')
            tip_card = loose.locator('#joints details.joint').first
            expect(tip_card.locator('summary .warn')).to_have_text(tips_at % '140 mm')
            if tip_card.get_attribute('open') is None:
                tip_card.locator('summary').click()
            expect(tip_card.locator('.joint-body > .warn')).to_have_text(tips_at % '140 mm' + '. Fix Shelf to the back or a side.')
            tip_card.scroll_into_view_if_needed()
            tip_card.screenshot(path=str(HERE / f'tip-card-{width}.png'))
            assert loose.evaluate('document.documentElement.scrollWidth') <= width, f'the tipping warning makes the page scroll sideways at {width} px'
            tip_card.locator('[data-jf-act=open-full]').click()
            assert loose.evaluate('woodworkingPlanner.project.joints.find((joint) => joint.kind === "runner").open') == 300, 'the tipping warning held the tray back'
            expect(tip_card.locator('.joint-body > .warn')).to_have_text(tips_at % '140 mm' + '. Fix Shelf to the back or a side.')
            tip_card.locator('[data-jf=length]').fill('140')
            expect(tip_card.locator('.joint-body > .warn')).to_be_empty()
            assert warned_rows() == [], warned_rows()
            tip_card.locator('[data-jf=length]').fill('300')
            loose.evaluate('localStorage.clear()')
            loose.close()

        tall_shelf = json.dumps({'format': 'woodworking-planner', 'version': 10, 'name': 'Tall shelf', 'joints': [], 'parts': [
            piece('Side', 2000, 300, '+y+z+x'), piece('Shelf', 764, 300, '+x-z+y', x=18, y=400)]})
        pinned = stored_page(1280, tall_shelf)
        pick(pinned, 'Side')
        pinned.click('#joint-add-open')
        pinned.select_option('#joint-kind', 'shelfPins')
        pinned.select_option('#joint-other', label='Shelf')
        expect(pinned.locator('#joint-add-note')).to_have_text('Shelf rests on pins in holes drilled in Side.')
        pinned.click('#joint-add-ok')
        pin_card = pinned.locator('details.joint[open]')
        expect(pin_card.locator('.jn')).to_have_text('Shelf pins · carries Shelf')
        expect(pin_card.locator('summary .dim')).to_have_text('2 × ⌀5 × 16 · holes 8 deep · gap 1')
        pin_pair = pinned.evaluate('(({ part, to }) => [part, to].map((id) => woodworkingPlanner.project.parts.find((p) => p.id === id).name))(woodworkingPlanner.project.joints[0])')
        assert pin_pair == ['Shelf', 'Side'], pin_pair
        hardware_rows = lambda: pinned.evaluate('[...document.querySelectorAll("#hardware-rows tr")].map((tr) => [...tr.children].map((td) => td.textContent).join(" | "))')
        assert hardware_rows() == ['2 × | Shelf pin | ⌀5 × 16 | Shelf – Side'], hardware_rows()
        expect(pinned.locator('#cut-rows tr', has_text='Side').locator('.shape-note')).to_have_text('2 shelf pin holes ⌀5')
        shelf_row = pinned.locator('#cut-rows tr').filter(has_text='Shelf', has_not_text='Side')
        expect(shelf_row.locator('.shape-note')).to_have_text('1 shorter than drawn, to fit on its shelf pins')
        expect(shelf_row).to_contain_text('763 × 300 × 18')
        pin_gap = pin_card.locator('[data-jf=gap]')
        expect(pin_gap).to_have_value('1')
        expect(pin_card).to_contain_text('Shelf is cut 1 mm shorter here so it goes in between the sides. It is drawn without the gap.')
        pin_gap.fill('11')
        expect(pin_card).to_contain_text('Enter a gap from 0 to 10 mm.')
        pin_gap.fill('9')
        expect(pin_card.locator('.joint-body > .warn')).to_have_text('The pins stand out 8 and the gap is 9, so Shelf would not reach them. Make the gap smaller.')
        expect(pinned.locator('#parts li').filter(has=pinned.locator('.nm', has_text=re.compile('^Side$'))).locator('.warn')).to_have_text('Gap too big for the pins')
        pin_gap.fill('0')
        expect(shelf_row.locator('.shape-note')).to_have_count(0)
        expect(shelf_row).to_contain_text('764 × 300 × 18')
        pin_gap.fill('1')
        expect(shelf_row).to_contain_text('763 × 300 × 18')
        expect(pinned.locator('#cut-from')).to_contain_text('2 shelf pin holes ⌀5')
        pin_card.locator('[data-jf=count]').fill('4')
        expect(pinned.locator('#cut-rows tr', has_text='Side').locator('.shape-note')).to_have_text('4 shelf pin holes ⌀5')
        assert hardware_rows() == ['4 × | Shelf pin | ⌀5 × 16 | Shelf – Side'], hardware_rows()
        pin_card.locator('[data-jf=depth]').fill('18')
        expect(pin_card.locator('.joint-body > .warn')).to_have_text('The holes (18) go right through Side (18 thick). Make them shallower.')
        expect(pinned.locator('#parts li').filter(has=pinned.locator('.nm', has_text=re.compile('^Side$'))).locator('.warn')).to_have_text('Pin holes too deep')
        pin_card.locator('[data-jf-act=suggest]').click()
        expect(pin_card.locator('summary .dim')).to_have_text('2 × ⌀5 × 16 · holes 8 deep · gap 1')
        expect(pin_card.locator('.joint-body > .warn')).to_be_empty()
        pin_card.locator('[data-jf=diameter]').fill('18')
        expect(pinned.locator('#parts li').filter(has=pinned.locator('.nm', has_text=re.compile('^Side$'))).locator('.warn')).to_have_text('Shelf pins too thick')
        pin_card.locator('[data-jf-act=suggest]').click()
        expect(pin_card.locator('.joint-body > .warn')).to_be_empty()
        pin_card.locator('[data-jf=holesAbove]').fill('6')
        pin_card.locator('[data-jf=holesBelow]').fill('2')
        expect(pin_card.locator('summary .dim')).to_have_text('2 × ⌀5 × 16 · holes 8 deep · gap 1 · extra holes 6 above, 2 below')
        holes_help = pin_card.locator('.help[data-live][role=status]')
        expect(holes_help).to_have_text('Extra holes every 32 mm in each row, so Shelf can be moved up or down.')
        for field in ['holesAbove', 'holesBelow']:
            assert pin_card.locator(f'[data-jf={field}]').get_attribute('aria-describedby') == holes_help.get_attribute('id'), f'{field} is not described by the help about its holes'
        assert pin_card.locator('[data-jf=gap]').get_attribute('aria-describedby') == pin_card.locator('.help[data-live]:not([role=status])').get_attribute('id')
        expect(pinned.locator('#cut-rows tr', has_text='Side').locator('.shape-note')).to_have_text('18 shelf pin holes ⌀5')
        assert hardware_rows() == ['2 × | Shelf pin | ⌀5 × 16 | Shelf – Side'], hardware_rows()
        assert sum(piece['type'] == 'hole' for piece in pinned.evaluate('woodworkingPlanner.drawn().hardware')) == 16, 'the extra holes are not drawn on the side'
        holes_help.evaluate(WATCH_NOTE)
        pin_card.locator('[data-jf=holesBelow]').fill('3')
        expect(pinned.locator('#cut-rows tr', has_text='Side').locator('.shape-note')).to_have_text('20 shelf pin holes ⌀5')
        assert pinned.evaluate('noteSeen') == [], 'the help about the holes is read again although it did not change'
        pin_card.locator('[data-jf=holesBelow]').fill('20')
        expect(holes_help).to_contain_text('8 of the 20 extra holes below are left out: they would be off Side or too near its end.')
        assert len(pinned.evaluate('noteSeen')) == 1, 'the left-out holes are not announced once'
        pin_card.locator('[data-jf=holesBelow]').fill('41')
        expect(pin_card.locator('.joint-error')).to_have_text('Enter a whole number from 0 to 40.')
        misaligned = pinned.evaluate(MISALIGNED_JOINT_FIELDS)
        assert not misaligned, f'the extra holes fields do not line up: {misaligned}'
        pinned.evaluate('localStorage.clear()')
        pinned.close()

        misplaced = stored_page(1280, json.dumps({'format': 'woodworking-planner', 'version': 11, 'name': 'Misplaced shelves', 'parts': [
            piece('Left side', 2000, 300, '+y+z+x'), piece('Low shelf', 764, 300, '+x-z+y', x=18, y=3),
            piece('Right side', 2000, 300, '+y+z+x', x=1000), piece('Top', 300, 300, '+x-z+y', x=1000, y=2000)],
            'joints': [{'kind': 'shelfPins', 'part': 1, 'to': 0, 'count': 2, 'diameter': 5, 'length': 16, 'depth': 8},
                       {'kind': 'shelfPins', 'part': 3, 'to': 2, 'count': 2, 'diameter': 5, 'length': 16, 'depth': 8}]}))
        misplaced_warn = lambda name: misplaced.locator('#parts li').filter(has=misplaced.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.warn')
        expect(misplaced_warn('Low shelf')).to_have_text('No room for the pins')
        expect(misplaced_warn('Top')).to_have_text('Joint doesn’t suit how the pieces meet')
        misplaced.evaluate('localStorage.clear()')
        misplaced.close()

        pins_on = lambda part, to, gap: {'kind': 'shelfPins', 'part': part, 'to': to, 'count': 2, 'diameter': 5, 'length': 16, 'depth': 8, 'gap': gap}
        gapped = stored_page(1280, json.dumps({'format': 'woodworking-planner', 'version': 15, 'name': 'Gaps', 'parts': [
            piece('Post', 2000, 300, '+y+z+x'), piece('Corner shelf', 764, 300, '+x-z+y', x=18, y=400, shape='triangle'),
            piece('Edge side', 2000, 300, '+y+z+x', x=1000), piece('Edge shelf', 300, 400, '+z+x+y', x=1018, y=400),
            piece('Front leg', 800, 40, '+y+z+x', x=2000, z=260), piece('Back leg', 800, 40, '+y+z+x', x=2000), piece('Leg shelf', 764, 300, '+x-z+y', x=2018, y=400),
            piece('Far side', 2000, 300, '+y+z+x', x=3000), piece('Loose shelf', 764, 300, '+x-z+y', x=3100, y=400)],
            'joints': [pins_on(1, 0, 1), pins_on(3, 2, 1), pins_on(6, 4, 1), pins_on(6, 5, 2), pins_on(8, 7, 1)]}))
        gapped_warn = lambda name: gapped.locator('#parts li').filter(has=gapped.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.warn')
        expect(gapped_warn('Corner shelf')).to_have_text('Gap needs a board')
        expect(gapped_warn('Post')).to_have_text('Gap needs a board')
        expect(gapped_warn('Loose shelf')).to_have_text('Joint no longer touches')
        for name, helps, cut in [('Corner shelf', [''], '764 × 300 × 18'), ('Loose shelf', [''], '764 × 300 × 18'),
                                 ('Edge shelf', ['Edge shelf is cut 1 mm narrower here so it goes in between the sides. It is drawn without the gap.'], '300 × 399 × 18'),
                                 ('Leg shelf', ['Leg shelf is cut 2 mm shorter here, once for the 2 pieces that hold this end: the largest of their gaps. It is drawn without the gap.'] * 2, '762 × 300 × 18')]:
            pick(gapped, name)
            expect(gapped.locator('#joints details.joint .help[data-live]:not([role=status])')).to_have_text(helps)
            expect(gapped.locator('#cut-from')).to_contain_text(cut)
        gapped.evaluate('localStorage.clear()')
        gapped.close()

        for parts, message in [([], 'No pieces yet. Add a piece and its cutting plan shows here.'),
                               ([{**piece('TSTAK box', 440, 300, '+x-z+y', thickness=180), 'reference': True}], 'Every piece is a reference, so there is nothing to cut. Untick Reference only on a piece to lay it out here.')]:
            uncut = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
            uncut.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            uncut.on('pageerror', lambda e: errors.append(str(e)))
            uncut.goto(URL)
            uncut.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(json.dumps({"format": "woodworking-planner", "version": 10, "name": "Uncut", "joints": [], "parts": parts}))}); localStorage.setItem("woodworking-planner:cut-view", "plan")')
            uncut.reload()
            expect(uncut.locator('#plan-empty')).to_be_visible()
            expect(uncut.locator('#plan-empty')).to_have_text(message)
            expect(uncut.locator('#plan-totals')).to_be_hidden()
            if parts:
                expect(uncut.locator('#viewport canvas')).to_have_attribute('aria-label', re.compile(r'^Uncut: 1 reference piece, '))
                pick(uncut, 'TSTAK box')
                uncut.click('#reference')
                expect(uncut.locator('#plan-empty')).to_be_hidden()
                expect(uncut.locator('section.stock-group')).to_have_count(1)
                expect(uncut.locator('#viewport canvas')).to_have_attribute('aria-label', re.compile(r'^Uncut: 1 board, '))
            uncut.evaluate('localStorage.clear()')
            uncut.close()

        handset = browser.new_page(locale='en-GB', viewport={'width': 360, 'height': 800})
        handset.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        handset.on('pageerror', lambda e: errors.append(str(e)))
        handset.goto(URL)
        handset.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(cabinet)})')
        handset.reload()
        handset.locator('#parts li').nth(4).locator('.row-main').click()
        handset.click('.tabs [data-tab=edit]')
        handset.click('#joint-add-open')
        handset.select_option('#joint-kind', 'hinge')
        handset.select_option('#joint-other', label='Left side')
        handset.click('#joint-add-ok')
        expect(handset.locator('details.joint[open] [data-jf=open][type=range]')).to_be_visible()
        assert handset.evaluate('document.documentElement.scrollWidth') <= 360, 'the joints panel scrolls sideways on a phone'
        handset.locator('details.joint[open]').screenshot(path=str(HERE / 'joint-360.png'))
        handset.click('.tabs [data-tab=cut]')
        clash = handset.evaluate("""[...document.querySelectorAll("#hardware-rows tr")].flatMap((tr) => {
            const boxes = [...tr.children].map((td) => td.getBoundingClientRect());
            return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).map(() => tr.textContent));
        })""")
        assert not clash, f'hardware cells overlap on a phone: {clash}'
        assert handset.evaluate('document.documentElement.scrollWidth') <= 360, 'the hardware list scrolls sideways on a phone'
        handset.screenshot(path=str(HERE / 'hardware-360.png'), full_page=True)
        handset.evaluate('localStorage.clear()')
        handset.close()

        frame_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Frame', 'joints': [], 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10},
            {'name': 'Far leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x', 'x': 645}]})
        for width, scheme in [(1280, 'light'), (360, 'light'), (1280, 'dark'), (360, 'dark')]:
            cut = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900}, color_scheme=scheme)
            cut.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            cut.on('pageerror', lambda e: errors.append(str(e)))
            cut.goto(URL)
            cut.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(frame_file)})')
            cut.reload()
            expect(cut.locator('#parts li')).to_have_count(3)
            pick = lambda name: cut.locator('#parts li').filter(has=cut.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.row-main').click()
            tab = lambda name: width == 360 and cut.click(f'.tabs [data-tab={name}]')
            tab('parts')
            pick('Leg')
            tab('edit')
            cut.click('#joint-add-open')
            groups = cut.evaluate('[...document.querySelectorAll("#joint-kind optgroup")].map((g) => [g.label, [...g.children].map((o) => o.textContent)])')
            assert groups[2] == ['Cut joints', ['Dado', 'Mortise and tenon', 'Dowels']], groups
            assert [g[0] for g in groups] == ['Fixings', 'Plates and brackets', 'Cut joints', 'Moving'], groups
            expect(cut.locator('#joint-kind')).to_have_value('screws')
            cut.select_option('#joint-kind', 'tenon')
            cut.select_option('#joint-other', label='Rail')
            expect(cut.locator('#joint-add-note')).to_have_text('Rail gets the tenon. The mortise is cut in Leg.')
            cut.select_option('#joint-kind', 'dado')
            expect(cut.locator('#joint-add-note')).to_have_text('The end of Rail sits in a groove cut across Leg.')
            cut.select_option('#joint-kind', 'tenon')
            cut.click('#joint-add-ok')
            card = cut.locator('details.joint[open]')
            expect(card.locator('.jn')).to_have_text('Mortise and tenon · takes Rail')
            expect(card.locator('summary .dim')).to_have_text('30 × 8 × 60 tenon · glued')
            assert card.locator('[data-jf=length]').get_attribute('data-length') == '', 'tenon length is a length field'
            card.locator('[data-jf=length]').fill('46')
            expect(card.locator('.joint-error')).to_have_text('Enter a length up to 45, the depth of Leg there, or tick Through tenon.')
            expect(card.locator('[data-jf=length]')).to_have_attribute('aria-invalid', 'true')
            card.locator('[data-jf=length]').fill('30')
            expect(card.locator('.joint-error')).to_be_empty()
            card.locator('[data-jf=through]').check()
            expect(card.locator('[data-jf=length]')).to_be_disabled()
            expect(card.locator('[data-jf=length]')).to_have_value('45')
            expect(card.locator('summary .dim')).to_have_text('45 × 8 × 60 through tenon · glued')
            expect(card.locator('[data-live]')).to_have_text('Shoulders: 8 on each face, 10 on each edge. Rail is cut 45 longer at this end.')
            expect(cut.locator('#cut-from')).to_have_text('Cut from 700 × 45 × 45 · Through mortise')
            tab('parts')
            pick('Rail')
            tab('edit')
            expect(cut.locator('#cut-from')).to_have_text('Cut from 645 × 80 × 24 · includes a 45 tenon')
            expect(cut.locator('#joints details.joint .jn')).to_have_text(['Mortise and tenon · into Leg'])
            cut.click('#joint-add-open')
            cut.select_option('#joint-kind', 'dowels')
            cut.select_option('#joint-other', label='Far leg')
            expect(cut.locator('#joint-add-note')).to_have_text('Holes are drilled in both pieces.')
            cut.click('#joint-add-ok')
            expect(cut.locator('details.joint[open] summary .dim')).to_have_text('2 × ⌀8 × 40 · glued')
            cut.locator('details.joint[open] [data-jf=diameter]').fill('24')
            expect(cut.locator('details.joint[open] .joint-error')).to_have_text('Enter a diameter under 24, the thickness of the thinner piece.')
            cut.locator('details.joint[open] [data-jf=diameter]').fill('8')
            expect(cut.locator('#cut-from')).to_have_text('Cut from 645 × 80 × 24 · includes a 45 tenon · 2 dowel holes ⌀8')
            assert cut.evaluate('document.documentElement.scrollWidth') <= width, f'cut joints scroll sideways at {width}'
            cut.wait_for_timeout(400)
            name = f'joinery-{width}{"-dark" if scheme == "dark" else ""}.png'
            cut.screenshot(path=str(HERE / name), full_page=True)
            tab('cut')
            rail_row = cut.locator('#cut-rows tr', has_text='Rail')
            expect(rail_row).to_contain_text('645 × 80 × 24')
            expect(rail_row.locator('.shape-note')).to_have_text('Length includes a 45 tenon · 2 dowel holes ⌀8')
            expect(cut.locator('#cut-rows tr', has_text='Far leg').locator('.shape-note')).to_have_text('2 dowel holes ⌀8')
            hardware = cut.locator('#hardware-rows tr', has_text='Dowel pin')
            expect(hardware).to_contain_text('2 ×')
            expect(hardware).to_contain_text('⌀8 × 40')
            expect(cut.locator('#hardware-rows tr', has_text='Wood glue')).to_contain_text('Rail – Leg')
            assert cut.locator('#parts .warn').count() == 0, 'pieces in a cut joint are flagged'
            cut.screenshot(path=str(HERE / name.replace('joinery', 'joinery-cut')), full_page=True)
            if width == 1280 and scheme == 'light':
                cut.click('#view-plan')
                rail_key = cut.locator('.stock-key button', has_text='Rail')
                expect(rail_key).to_contain_text('645 × 80')
                tenon = cut.locator('#joints details.joint', has_text='into Leg')
                if tenon.get_attribute('open') is None:
                    tenon.locator('summary').click()
                tenon.locator('[data-jf=through]').uncheck()
                expect(rail_key).to_contain_text('630 × 80')
                tenon.locator('[data-jf=through]').check()
                expect(rail_key).to_contain_text('645 × 80')
                cut.click('#view-list')
            tab('edit')
            cut.locator('#editor input[name=shape][value=free]').check(force=True)
            tab('parts')
            rail_item = cut.locator('#parts li').filter(has=cut.locator('.nm', has_text=re.compile('^Rail$')))
            expect(rail_item.locator('.warn')).to_have_text('Not a board')
            cut.evaluate('localStorage.clear()')
            cut.close()

        turned_file = json.dumps({'format': 'woodworking-planner', 'version': 6, 'name': 'Frame', 'parts': [
            {'name': 'Leg', 'length': 45, 'width': 700, 'thickness': 45, 'pose': '+x+y+z', 'grain': False},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10}],
            'joints': [{'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True}]})
        turned = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        turned.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        turned.on('pageerror', lambda e: errors.append(str(e)))
        turned.goto(URL)
        turned.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(turned_file)})')
        turned.reload()
        expect(turned.locator('#parts li .warn')).to_have_text(['Joint no longer fits', 'Joint no longer fits'])
        turned.evaluate('localStorage.clear()')
        turned.close()

        sloped_file = json.dumps({'format': 'woodworking-planner', 'version': 5, 'name': 'Sloped', 'parts': [
            {'name': 'Triangle', 'shape': 'triangle', 'length': 400, 'width': 400, 'thickness': 45, 'pose': '+x+y+z', 'y': 600},
            {'name': 'Post', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+y-x+z', 'x': 320, 'z': 10},
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x', 'x': 1000},
            {'name': 'Top rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 1045, 'y': 680, 'z': 10}],
            'joints': [
                {'kind': 'tenon', 'part': 1, 'to': 0, 'length': 265, 'thickness': 8, 'width': 60, 'through': False, 'glued': True},
                {'kind': 'tenon', 'part': 3, 'to': 2, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True}]})
        sloped = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        sloped.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        sloped.on('pageerror', lambda e: errors.append(str(e)))
        sloped.goto(URL)
        sloped.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(sloped_file)})')
        sloped.reload()
        expect(sloped.locator('#parts li .warn')).to_have_text(['Tenon too big'] * 4)
        sloped_item = lambda name: sloped.locator('#parts li').filter(has=sloped.locator('.nm', has_text=re.compile(f'^{name}$')))
        sloped_item('Post').locator('.row-main').click()
        card = sloped.locator('details.joint').first
        card.locator('summary').click()
        expect(card.locator('.joint-body > .warn')).to_have_text('The tenon (265) is longer than Triangle is deep there (10). Shorten it or tick Through tenon.')
        card.locator('[data-jf-act=suggest]').click()
        expect(card.locator('summary .dim')).to_have_text('5 × 8 × 60 tenon · glued')
        expect(card.locator('.joint-body > .warn')).to_be_empty()
        sloped_item('Top rail').locator('.row-main').click()
        card = sloped.locator('details.joint').first
        card.locator('summary').click()
        expect(card.locator('.joint-body > .warn')).to_have_text('The tenon (60) is wider than where Top rail meets Leg (20). Make it narrower.')
        card.locator('[data-jf=width]').fill('21')
        expect(card.locator('.joint-error')).to_have_text('Enter a width up to 20, where Top rail meets Leg.')
        card.locator('[data-jf-act=suggest]').click()
        expect(card.locator('summary .dim')).to_have_text('30 × 8 × 10 tenon · glued')
        expect(sloped.locator('#parts li .warn')).to_have_count(0)
        rounded_rail = json.dumps({'format': 'woodworking-planner', 'version': 5, 'name': 'Rounded', 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10,
             'corners': 'rounded', 'cornerRadius': 20, 'cornerTopLeft': True, 'cornerTopRight': True, 'cornerBottomLeft': True, 'cornerBottomRight': True}],
            'joints': [{'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True}]})
        sloped.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(rounded_rail)})')
        sloped.reload()
        sloped_item('Rail').locator('.row-main').click()
        expect(sloped.locator('details.joint').first.locator('summary .warn')).to_have_text('The tenon (60) is wider than where Rail meets Leg (40.6)')
        sloped.evaluate('localStorage.clear()')
        sloped.close()

        offline_context = browser.new_context(locale='en-GB', viewport={'width': 1280, 'height': 900})
        away = offline_context.new_page()
        away.on('pageerror', lambda e: errors.append(str(e)))
        away.goto(URL)
        expect(away.locator('#parts li')).to_have_count(7)
        away.wait_for_function('navigator.serviceWorker.controller !== null', timeout=15000)
        offline_context.set_offline(True)
        away.reload()
        expect(away.locator('#parts li')).to_have_count(7)
        assert away.evaluate('typeof woodworkingPlanner') == 'object', 'the app did not start offline'
        offline_context.close()

        free = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        free.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        free.on('pageerror', lambda e: errors.append(str(e)))
        free.goto(URL)
        expect(free.locator('#parts li')).to_have_count(7)
        dialog = free.locator('#outline-dialog')
        rows = free.locator('#outline-points li')
        field = lambda n, axis: free.get_by_label(f'Point {n}, {axis}, in millimetres', exact=True)
        piece = lambda: free.evaluate('woodworkingPlanner.project.parts.at(-1)')
        outline_of = lambda: [[p['x'], p['y'], p['bend']] for p in piece()['points']]
        DEFAULT = [[0, 0, 0], [400, 0, 0], [400, 200, 0], [300, 300, 0], [0, 300, 0]]

        free.get_by_role('button', name='Add free shape').click()
        expect(free.locator('#parts li')).to_have_count(8)
        expect(dialog).to_be_visible()
        expect(free.locator('#outline-title')).to_have_text('Outline of Free shape')
        expect(rows).to_have_count(5)
        expect(field(4, 'from left')).to_have_value('300')
        expect(free.locator('#outline-svg')).to_be_focused()
        expect(free.locator('#outline-svg .blank-label')).to_have_text('Blank 400 × 300')
        assert outline_of() == DEFAULT, outline_of()
        free.screenshot(path=str(HERE / 'outline-1280-light.png'))

        field(3, 'from left').fill('450')
        expect(free.locator('#outline-points li.sel')).to_have_count(1)
        expect(free.locator('#outline-points li').nth(2)).to_have_class(re.compile(r'\bsel\b'))
        expect(free.locator('#outline-svg .blank-label')).to_have_text('Blank 450 × 300')
        field(1, 'bend').fill('500')
        expect(field(1, 'bend')).to_have_attribute('aria-invalid', 'true')
        expect(free.locator('#outline-points li').nth(0).locator('.field-error')).to_have_text('Enter a bend from -200 to 200, half the length of this edge.')
        field(1, 'bend').fill('-30')
        expect(field(1, 'bend')).not_to_have_attribute('aria-invalid', 'true')
        free.click('#outline-undo')
        expect(field(1, 'bend')).to_have_value('0')
        expect(field(3, 'from left')).to_have_value('450')
        free.click('#outline-undo')
        expect(field(3, 'from left')).to_have_value('400')
        free.click('#outline-redo')
        expect(field(3, 'from left')).to_have_value('450')

        field(2, 'from bottom').fill('400')
        expect(free.locator('#outline-problem')).to_contain_text('The outline crosses itself between points')
        expect(free.locator('#outline-done')).to_have_attribute('aria-disabled', 'true')
        expect(free.locator('#outline-svg .edge-bad')).to_have_count(2)
        free.click('#outline-done', force=True)
        expect(dialog).to_be_visible()
        free.focus('#outline-svg')
        free.keyboard.press('Control+z')
        expect(free.locator('#outline-problem')).to_have_text('')
        expect(free.locator('#outline-done')).not_to_have_attribute('aria-disabled', 'true')

        free.focus('#outline-svg')
        free.keyboard.press('PageDown')
        expect(free.locator('#outline-points li').nth(2)).to_have_class(re.compile(r'\bsel\b'))
        free.keyboard.press('ArrowRight')
        expect(field(3, 'from left')).to_have_value('460')
        free.keyboard.press('Shift+ArrowUp')
        expect(field(3, 'from bottom')).to_have_value('201')
        assert free.evaluate('woodworkingPlanner.project.parts.at(-1).x') == piece()['x'], 'arrow keys in the outline moved the piece'

        free.click('#outline-add')
        expect(rows).to_have_count(6)
        expect(field(4, 'from left')).to_have_value('380')
        free.click('#outline-remove')
        expect(rows).to_have_count(5)

        circle = free.locator('#outline-svg circle.pt').nth(1)
        box = laid_out_box(circle)
        x0, y0 = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
        before = field(2, 'from left').input_value()
        free.mouse.move(x0, y0)
        free.mouse.down()
        free.mouse.move(x0 + 30, y0 + 5, steps=5)
        free.mouse.move(x0 + 60, y0 + 10, steps=5)
        free.mouse.up()
        moved = field(2, 'from left').input_value()
        assert float(moved) > float(before) and float(moved) % 10 == 0, f'dragging point 2 with Snap on left it at {moved}'
        free.click('#outline-undo')
        expect(field(2, 'from left')).to_have_value(before)

        handle = laid_out_box(free.locator('#outline-svg .bend-handle').nth(0))
        hx, hy = handle['x'] + handle['width'] / 2, handle['y'] + handle['height'] / 2
        free.mouse.move(hx, hy)
        free.mouse.down()
        free.mouse.move(hx, hy + 40, steps=8)
        free.mouse.up()
        bend = float(field(1, 'bend').input_value())
        assert bend > 0, f"dragging the first edge's diamond outward gave bend {bend}"
        free.focus('#outline-svg')
        free.keyboard.press('PageUp')
        free.keyboard.press('PageUp')
        free.keyboard.press('PageUp')
        expect(free.locator('#outline-points li').nth(0)).to_have_class(re.compile(r'\bsel\b'))
        expect(free.locator('#outline-straighten')).not_to_have_attribute('aria-disabled', 'true')
        free.click('#outline-straighten')
        expect(field(1, 'bend')).to_have_value('0')
        free.click('#outline-straighten', force=True)
        expect(free.locator('#outline-note')).to_have_text('That edge is already straight.')

        free.click('#outline-draw')
        expect(free.locator('#outline-draw')).to_have_attribute('aria-pressed', 'true')
        expect(free.locator('#outline-draw-help')).to_be_visible()
        expect(free.locator('#outline-svg circle.pt')).to_have_count(0)
        svg = laid_out_box(free.locator('#outline-svg'))
        cx, cy, r = svg['x'] + svg['width'] / 2, svg['y'] + svg['height'] / 2, min(svg['width'], svg['height']) / 3
        free.mouse.move(cx + r, cy)
        free.mouse.down()
        for k in range(1, 73):
            free.mouse.move(cx + r * math.cos(k * math.pi / 36), cy + r * math.sin(k * math.pi / 36))
        free.mouse.up()
        expect(free.locator('#outline-draw')).to_have_attribute('aria-pressed', 'false')
        count = rows.count()
        assert 3 <= count <= 8, f'a drawn circle became {count} points'
        assert free.locator('#outline-points input[aria-label$="bend"]').evaluate_all('(all) => all.every((f) => Number(f.value) > 0)'), 'a drawn circle has straight edges'
        free.click('#outline-draw')
        free.mouse.move(cx, cy)
        free.mouse.down()
        free.mouse.move(cx + 2, cy + 1)
        free.mouse.move(cx + 3, cy + 3)
        free.mouse.up()
        expect(free.locator('#outline-note')).to_have_text('That was too small to be an outline. Draw a bigger one.')
        expect(rows).to_have_count(count)
        free.click('#outline-draw')

        free.click('#outline-cancel')
        expect(free.locator('#outline-discard')).to_be_visible()
        expect(free.locator('#outline-keep')).to_be_focused()
        free.keyboard.press('Escape')
        expect(dialog).to_be_visible()
        expect(free.locator('#outline-cancel')).to_be_visible()
        free.keyboard.press('Escape')
        free.click('#outline-discard-yes')
        expect(dialog).to_be_hidden()
        assert outline_of() == DEFAULT, outline_of()
        expect(free.locator('.row.sel .row-main')).to_be_focused()
        expect(free.locator('.row.sel .dim')).to_have_text('Free 400 × 300 × 18')
        expect(free.locator('#cut-rows .shape-note')).to_have_text(['Free shape, 5 points'])
        expect(free.locator('#free-preview path')).to_have_attribute('fill', re.compile('#'))

        free.click('#edit-outline')
        expect(dialog).to_be_visible()
        free.keyboard.press('Escape')
        expect(dialog).to_be_hidden()
        expect(free.locator('#edit-outline')).to_be_focused()
        free.click('#edit-outline')
        field(3, 'from bottom').fill('260')
        field(1, 'bend').fill('-20')
        free.click('#outline-done')
        expect(dialog).to_be_hidden()
        assert outline_of()[2][1] == 260 and outline_of()[0][2] == -20, outline_of()
        expect(free.locator('#editor [name=length]')).to_have_value('400')
        expect(free.locator('#cut-from')).to_have_text('Cut from 400 × 300 × 18')
        free.keyboard.press('Control+z')
        assert outline_of() == DEFAULT, f'Done was not one undo step: {outline_of()}'
        free.keyboard.press('Control+Shift+z')
        free.fill('#editor [name=length]', '800')
        assert outline_of()[1][0] == 800, outline_of()
        expect(free.locator('.row.sel .dim')).to_have_text('Free 800 × 300 × 18')
        free.fill('#editor [name=length]', '0.1')
        expect(free.locator('#length-error')).to_have_text('Enter a bigger length: at this one, points of the outline come within 1 mm of each other.')
        free.fill('#editor [name=length]', '800')

        free.click('#lock')
        expect(free.locator('#edit-outline')).to_have_attribute('aria-disabled', 'true')
        free.click('#edit-outline', force=True)
        expect(dialog).to_be_hidden()
        expect(free.locator('#editor-note')).to_have_text('Free shape is locked. Unlock it first to change its outline.')
        free.click('#lock')

        free.locator('#parts li').nth(4).locator('.row-main').click()
        free.click('.shape-pick .choice:has-text("Free")')
        expect(dialog).to_be_hidden()
        assert free.evaluate('woodworkingPlanner.project.parts[4].points.length') == 4
        expect(free.locator('#editor [name=length]')).to_have_value('764')
        kept = free.evaluate('woodworkingPlanner.project.parts[4].points')
        free.click('.shape-pick .choice:has-text("Arc")')
        free.fill('#editor [name=sweep]', '360')
        free.click('.shape-pick .choice:has-text("Free")')
        expect(free.locator('#editor input[name=shape][value=free]')).to_be_checked()
        assert free.evaluate('woodworkingPlanner.project.parts[4].points') == kept, 'switching back to Free lost the outline'
        free.locator('#parts li').nth(5).locator('.row-main').click()
        free.click('.shape-pick .choice:has-text("Arc")')
        free.fill('#editor [name=sweep]', '360')
        free.click('.shape-pick .choice:has-text("Free")')
        expect(free.locator('#shape-error')).to_have_text('A full ring has a hole, and a free shape can’t. Make the sweep less than 360° first.')
        expect(free.locator('#editor input[name=shape][value=arc]')).to_be_checked()
        free.click('.shape-pick .choice:has-text("Board")')
        free.fill('#editor [name=width]', '0.5')
        free.click('.shape-pick .choice:has-text("Free")')
        expect(free.locator('#shape-error')).to_have_text('This piece is too small for a free shape: points of its outline would be less than 1 mm apart.')
        expect(free.locator('#editor input[name=shape][value=board]')).to_be_checked()
        free.reload()
        expect(free.locator('#parts li')).to_have_count(8)
        expect(free.locator('#parts li').last.locator('.dim')).to_have_text('Free 800 × 300 × 18')
        free.close()

        keys = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        keys.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        keys.on('pageerror', lambda e: errors.append(str(e)))
        keys.goto(URL)
        point = lambda n, axis: keys.get_by_label(f'Point {n}, {axis}, in millimetres', exact=True)
        note = keys.locator('#outline-note')
        keys.get_by_role('button', name='Add free shape').click()
        expect(keys.locator('#outline-snap')).to_have_attribute('title', 'Points land on a 10 mm grid while dragging (hold Alt for the opposite)')
        point(3, 'from left').fill('450')
        keys.focus('#outline-undo')
        keys.keyboard.press('Enter')
        expect(point(3, 'from left')).to_have_value('400')
        expect(keys.locator('#outline-undo')).to_be_focused()
        expect(keys.locator('#outline-undo')).to_have_attribute('aria-disabled', 'true')
        keys.keyboard.press('Enter')
        expect(note).to_have_text('Nothing to undo.')
        keys.focus('#outline-redo')
        keys.keyboard.press('Enter')
        expect(point(3, 'from left')).to_have_value('450')
        expect(keys.locator('#outline-redo')).to_be_focused()
        keys.keyboard.press('Control+z')
        expect(point(3, 'from left')).to_have_value('400')

        keys.focus('#outline-svg')
        for _ in range(5):
            keys.keyboard.press('PageUp')
        keys.keyboard.press('PageDown')
        expect(note).to_have_text('Point 2 of 5, 400 from left, 0 from bottom.')
        keys.keyboard.press('ArrowUp')
        expect(note).to_have_text('Point 2 of 5, 400 from left, 10 from bottom.')
        keys.click('#outline-draw')
        expect(note).to_have_text('Draw is on. Draw the outline in one stroke and lift to finish.')
        svg = laid_out_box(keys.locator('#outline-svg'))
        cx, cy, r = svg['x'] + svg['width'] / 2, svg['y'] + svg['height'] / 2, min(svg['width'], svg['height']) / 3
        keys.mouse.move(cx + r, cy)
        keys.mouse.down()
        for k in range(1, 73):
            keys.mouse.move(cx + r * math.cos(k * math.pi / 36), cy + r * math.sin(k * math.pi / 36))
        keys.mouse.up()
        expect(note).to_contain_text('Outline drawn with ')

        keys.keyboard.press('Control+z')
        point(3, 'from left').fill('450')
        bend = point(1, 'bend')
        bend.click()
        keys.keyboard.press('Control+a')
        keys.keyboard.type('500')
        expect(bend).to_have_attribute('aria-invalid', 'true')
        keys.keyboard.press('Control+z')
        expect(point(3, 'from left')).to_have_value('450')
        expect(bend).not_to_have_value('500')

        keys.click('#outline-cancel')
        question = keys.get_by_role('group', name='Discard the changes to this outline?')
        expect(question).to_be_visible()
        expect(question.get_by_role('button', name='Keep editing')).to_be_focused()
        keys.click('#outline-discard-yes')
        expect(keys.locator('#outline-dialog')).to_be_hidden()
        keys.close()

        for width, height in [(320, 256), (667, 375)]:
            short = browser.new_page(locale='en-GB', viewport={'width': width, 'height': height}, has_touch=True)
            short.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            short.on('pageerror', lambda e: errors.append(str(e)))
            short.goto(URL)
            short.locator('[data-add-shape=free]:visible').first.click()
            expect(short.locator('#outline-dialog')).to_be_visible()
            for label in ['Point 1, from left, in millimetres', 'Point 5, bend, in millimetres']:
                cell = short.get_by_label(label, exact=True)
                cell.click(timeout=5000)
                expect(cell).to_be_focused()
            assert laid_out_box(short.locator('#outline-points'))['height'] > 80, f'at {width} × {height} the points table has collapsed'
            short.screenshot(path=str(HERE / f'outline-{width}x{height}.png'))
            short.click('#outline-done', timeout=5000)
            expect(short.locator('#outline-dialog')).to_be_hidden()
            short.evaluate('document.getElementById("edit-outline").click()')
            expect(short.locator('#outline-dialog')).to_be_visible()
            short.click('#outline-cancel', timeout=5000)
            expect(short.locator('#outline-dialog')).to_be_hidden()
            short.close()

        for width, scheme in [(360, 'light'), (360, 'dark'), (320, 'light'), (1280, 'dark')]:
            small = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 740}, color_scheme=scheme, has_touch=width < 1280)
            small.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            small.on('pageerror', lambda e: errors.append(str(e)))
            small.goto(URL)
            expect(small.locator('#parts li')).to_have_count(7)
            adder = small.locator('.add-bar [data-add-shape=free]') if width < 1280 else small.locator('.parts [data-add-shape=free]')
            adder.click()
            expect(small.locator('#outline-dialog')).to_be_visible()
            size = laid_out_box(small.locator('#outline-dialog'))
            if width < 1280:
                assert abs(size['width'] - width) < 1 and size['x'] == 0, f'at {width} px the outline editor is not full screen: {size}'
                done = laid_out_box(small.locator('#outline-done'))
                assert done['y'] + done['height'] <= 740 and done['height'] >= 40, f'at {width} px Done is off screen or small: {done}'
                fits = small.evaluate('[...document.querySelectorAll("#outline-dialog *")].every((el) => el.getBoundingClientRect().right <= innerWidth + 0.5)')
                assert fits, f'at {width} px something in the outline editor runs off the side'
                point = laid_out_box(small.locator('#outline-svg circle.pt').nth(2))
                px, py = point['x'] + point['width'] / 2, point['y'] + point['height'] / 2
                small.evaluate(f"""(() => {{
                    const svg = document.getElementById("outline-svg");
                    const fire = (type, x, y) => svg.dispatchEvent(new PointerEvent(type, {{ bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, buttons: 1 }}));
                    fire("pointerdown", {px + 12}, {py + 12});
                    fire("pointermove", {px + 20}, {py + 15});
                    fire("pointermove", {px + 40}, {py + 20});
                }})()""")
                expect(small.locator('#outline-chip')).to_be_visible()
                expect(small.locator('#outline-chip')).to_contain_text('Point 3 · ')
                small.screenshot(path=str(HERE / f'outline-{width}-{scheme}.png'))
                small.evaluate(f"""document.getElementById("outline-svg").dispatchEvent(new PointerEvent("pointerup", {{ bubbles: true, pointerId: 7, pointerType: "touch", isPrimary: true, clientX: {px + 40}, clientY: {py + 20} }}))""")
                expect(small.locator('#outline-chip')).to_be_hidden()
                assert small.get_by_label('Point 3, from left, in millimetres', exact=True).input_value() != '400', 'a touch drag did not move point 3'
            else:
                small.screenshot(path=str(HERE / f'outline-{width}-{scheme}.png'))
            small.click('#outline-done')
            expect(small.locator('#outline-dialog')).to_be_hidden()
            if width < 1280:
                small.click('.tabs [data-tab=edit]')
            small.locator('.inspector fieldset').nth(1).screenshot(path=str(HERE / f'free-size-{width}-{scheme}.png'))
            assert small.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px a free shape scrolls sideways'
            small.close()

        dark = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900}, color_scheme='dark')
        dark.goto(URL)
        dark.wait_for_timeout(600)
        panel = dark.evaluate('getComputedStyle(document.querySelector(".bar")).backgroundColor')
        dark.locator('#parts li').first.locator('.row-main').click()
        for field in ['#project-name', '#editor .shapes', '#editor [name=length]', '#units']:
            edge = dark.evaluate(f'getComputedStyle(document.querySelector("{field}")).borderTopColor')
            assert contrast(edge, panel) >= 3, f'dark {field} border {edge} is {contrast(edge, panel):.2f}:1'
        dark.screenshot(path=str(HERE / 'dark-1280.png'))
        dark.close()

        planner = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        planner.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        planner.on('pageerror', lambda e: errors.append(str(e)))
        planner.goto(URL)
        expect(planner.locator('#parts li')).to_have_count(7)
        expect(planner.locator('#view-list')).to_have_attribute('aria-pressed', 'true')
        expect(planner.locator('#plan')).to_be_hidden()
        planner.click('#view-plan')
        expect(planner.locator('#view-plan')).to_have_attribute('aria-pressed', 'true')
        expect(planner.locator('#plan')).to_be_visible()
        expect(planner.locator('#cut-rows')).to_be_hidden()
        expect(planner.locator('#hardware-empty')).to_be_hidden()
        expect(planner.locator('#overall')).to_be_visible()
        expect(planner.locator('#plan-totals')).to_contain_text('Buy 1 sheet and 3 boards')
        expect(planner.locator('#plan-totals')).to_contain_text('% waste')
        expect(planner.locator('#plan-totals')).not_to_contain_text('fit')
        groups = planner.locator('section.stock-group')
        expect(groups).to_have_count(2)
        expect(groups.nth(0).locator('.jn')).to_have_text('Birch plywood · 6 mm')
        expect(groups.nth(0).locator('.dim').first).to_have_text(re.compile(r'^Buy 1 sheet · 2440 × 1220 · \d+% waste$'))
        expect(groups.nth(1).locator('.jn')).to_have_text('Pine · 18 mm')
        expect(groups.nth(1).locator('.dim').first).to_have_text(re.compile(r'^Buy 3 boards · 2400 × 244 · \d+% waste$'))
        expect(planner.locator('figure.stock-sheet')).to_have_count(4)
        expect(planner.locator('figure.stock-sheet figcaption').first).to_have_text(re.compile(r'^Sheet 1 of 1 · 2440 × 1220 · 1 piece · \d+% waste$'))
        expect(groups.nth(1).locator('figcaption').first).to_have_text(re.compile(r'^Board 1 of 3 · 2400 × 244 · \d pieces? · \d+% waste$'))
        expect(planner.locator('.stock-key button')).to_have_count(7)
        expect(planner.locator('.stock-key button').first).to_have_text('1 Back panel 1000 × 800')
        assert planner.evaluate('[...document.querySelectorAll("figure.stock-sheet svg")].every((svg) => svg.getAttribute("aria-hidden") === "true")')
        sizes = planner.evaluate('[...new Set([...document.querySelectorAll("figure.stock-sheet svg text")].map((t) => getComputedStyle(t).fontSize))]')
        assert sizes == ['11px'], f'diagram text is not all 11 px: {sizes}'
        widths = planner.evaluate('[...document.querySelectorAll("figure.stock-sheet")].map((f) => [Math.round(f.querySelector("svg").getBoundingClientRect().width), Math.round(f.getBoundingClientRect().width)])')
        assert all(abs(a - b) <= 1 for a, b in widths), f'diagrams are not as wide as the pane: {widths}'
        hex_in_svg = planner.evaluate('[...document.querySelectorAll("figure.stock-sheet svg *")].filter((n) => /#/.test(n.getAttribute("stroke") ?? "")).length')
        assert hex_in_svg == 0, 'a diagram stroke uses a fixed colour'
        expect(planner.locator('figure.stock-sheet .piece-label')).not_to_have_count(0)
        expect(planner.locator('figure.stock-sheet text', has_text='→ grain')).to_have_count(4)

        side = planner.locator('.stock-key button', has_text='Side').first
        side.focus()
        planner.keyboard.press('Enter')
        expect(planner.locator('.row.sel .nm')).to_have_text('Side')
        expect(planner.locator('#view-sel')).to_contain_text('Side')
        expect(planner.locator('.stock-key button[aria-pressed=true]')).to_have_count(1)
        expect(planner.locator('.stock-key button[aria-pressed=true]')).to_be_focused()
        expect(planner.locator('figure.stock-sheet rect.sel')).to_have_count(1)
        side_spot = lambda: planner.evaluate('JSON.stringify(woodworkingPlanner.project.parts.map((p) => [p.x, p.y, p.z]))')
        before_keys = side_spot()
        picked_key = planner.locator('.stock-key button[aria-pressed=true]')
        for key in ('Delete', 'Backspace', 'ArrowRight', 'Shift+ArrowUp'):
            planner.keyboard.press(key)
        expect(planner.locator('#parts li')).to_have_count(7)
        assert side_spot() == before_keys, 'a key from the plan moved or deleted the picked piece'
        expect(picked_key).to_be_focused()
        planner.keyboard.press('Escape')
        expect(planner.locator('.row.sel')).to_have_count(0)
        for elsewhere in ('#view-plan', '#save-file'):
            side.click()
            planner.focus(elsewhere)
            for key in ('Delete', 'Backspace', 'ArrowRight', 'Shift+ArrowUp'):
                planner.keyboard.press(key)
            expect(planner.locator('#parts li')).to_have_count(7)
            assert side_spot() == before_keys, f'a key from {elsewhere} moved or deleted the picked piece'
        planner.focus('#viewport canvas')
        planner.keyboard.press('ArrowRight')
        assert side_spot() != before_keys, 'an arrow key from the 3D view no longer moves the picked piece'
        planner.keyboard.press('Control+z')
        assert side_spot() == before_keys
        planner.locator('figure.stock-sheet rect.piece[data-id]').first.click()
        expect(planner.locator('.row.sel .nm')).to_have_text('Back panel')

        planner.fill('#kerf', '12')
        expect(planner.locator('#kerf')).to_have_attribute('aria-invalid', 'true')
        expect(planner.locator('#kerf-error')).to_have_text('Enter a kerf from 0 to 10.')
        planner.fill('#kerf', '0')
        expect(planner.locator('#kerf')).not_to_have_attribute('aria-invalid', 'true')
        assert planner.evaluate('woodworkingPlanner.project.cutting.kerf') == 0
        planner.fill('#trim', '101')
        expect(planner.locator('#trim-error')).to_have_text('Enter a trim from 0 to 100.')
        planner.fill('#trim', '10')
        assert planner.evaluate('woodworkingPlanner.project.cutting.trim') == 10
        expect(planner.locator('figure.stock-sheet rect.trim')).to_have_count(4)
        planner.click('#undo')
        assert planner.evaluate('woodworkingPlanner.project.cutting.trim') == 0
        expect(planner.locator('#trim')).to_have_value('0')
        planner.click('#redo')
        planner.fill('#trim', '0')

        pine = groups.nth(1)
        expect(pine.locator('select')).to_have_value('2400x244')
        expect(pine.locator('.stock-list legend')).to_have_text('Stock size (mm)')
        expect(pine.locator('.stock-row button')).to_have_count(0)
        expect(pine.get_by_role('combobox', name='Stock size', exact=True)).to_have_count(1)
        expect(pine.locator('.stock-add')).to_have_text('Add a stock size')
        assert pine.locator('optgroup').evaluate_all('(groups) => groups.map((g) => g.label)') == ['Boards', 'Glued panels', 'Boards (inches)', 'Glued panels (inches)']
        assert groups.nth(0).locator('optgroup').evaluate_all('(groups) => groups.map((g) => g.label)') == ['Sheets', 'Sheets (inches)']
        assert pine.locator('optgroup').nth(2).locator('option').nth(5).text_content() == '≈ 2438.4 × 235'
        expect(pine.locator('.own')).to_be_hidden()
        pine.locator('select').select_option('own')
        expect(pine.locator('.own')).to_be_visible()
        expect(pine.locator('.own input').nth(0)).to_have_value('2400')
        expect(pine.locator('.own input').nth(1)).to_have_value('244')
        assert planner.evaluate('woodworkingPlanner.project.cutting.stock["pine:18"]') == [{'length': 2400, 'width': 244, 'own': True}]
        pine.locator('.own input').nth(0).fill('50')
        expect(pine.locator('.own .field-error').nth(0)).to_have_text('Enter a length from 100 to 10000.')
        pine.locator('.own input').nth(0).fill('3000')
        expect(pine.locator('.own input').nth(0)).to_be_focused()
        expect(pine.locator('.dim').first).to_contain_text('3000 × 244')
        REOPENS = 'import("./src/project.js").then(({ parseProject }) => { parseProject(localStorage.getItem("woodworking-planner:project")); return true; })'
        pine.locator('select').select_option('2400x94')
        pine.locator('select').select_option('own')
        pine.locator('.own input').nth(0).fill('2540')
        expect(pine.locator('.own .field-error').nth(1)).to_have_text('Enter a width from 100 to 10000.')
        expect(pine.locator('.own input').nth(1)).to_have_attribute('aria-invalid', 'true')
        assert planner.evaluate('woodworkingPlanner.project.cutting.stock["pine:18"]') == [{'length': 2400, 'width': 94, 'own': True}]
        assert planner.evaluate(REOPENS), 'an own size with a preset width under 100 mm was saved and no longer opens'
        pine.locator('.own input').nth(1).focus()
        expect(pine.locator('.own input').nth(0)).to_have_value('2540')
        pine.locator('.own input').nth(1).fill('150')
        expect(pine.locator('.own .field-error')).to_have_text(['', ''])
        assert planner.evaluate('woodworkingPlanner.project.cutting.stock["pine:18"]') == [{'length': 2540, 'width': 150, 'own': True}]
        assert planner.evaluate(REOPENS)
        pine.locator('select').select_option('2400x144')
        expect(pine.locator('.own')).to_be_hidden()
        expect(pine.locator('p.warn')).to_have_count(6)
        expect(pine.locator('p.warn').first).to_have_text(re.compile(r'^\w+ \(\d+ × 244\) is bigger than the 2400 × 144 board\. Pick a bigger stock size or make the piece smaller\.$'))
        expect(planner.locator('#plan-totals')).to_contain_text('6 pieces don’t fit')
        expect(pine.locator('.dim').first).to_have_text('Buy 0 boards · 2400 × 144')
        expect(pine.locator('figure.stock-sheet')).to_have_count(0)
        expect(planner.locator('#parts li .warn', has_text='Doesn’t fit its stock')).to_have_count(6)
        expect(pine.locator('.stock-warnings')).to_have_attribute('role', 'status')
        expect(pine.locator('p.warn[role]')).to_have_count(0)
        pine.locator('.stock-warnings').evaluate('(node) => { window.warnBatches = 0; new MutationObserver(() => warnBatches++).observe(node, { childList: true, characterData: true, subtree: true }); }')
        planner.locator('.stock-key button', has_text='Back panel').click()
        planner.keyboard.press('Escape')
        planner.locator('#parts li').nth(3).locator('.row-main').click()
        planner.keyboard.press('Escape')
        planner.locator('.stock-key button', has_text='Back panel').click()
        planner.fill('#editor [name=name]', 'Back')
        planner.fill('#editor [name=name]', 'Back panel')
        planner.keyboard.press('Escape')
        planner.click('#view-list')
        planner.click('#view-plan')
        expect(pine.locator('p.warn')).to_have_count(6)
        assert planner.evaluate('warnBatches') == 0, 'the misfit warnings were rewritten though their text stayed the same'
        planner.locator('#parts li').nth(1).locator('.row-main').click()
        planner.fill('#editor [name=name]', 'Left side')
        expect(pine.locator('p.warn', has_text='Left side')).to_have_count(1)
        assert planner.evaluate('warnBatches') == 1, 'a changed misfit was not written in one go'
        pine.locator('select').select_option('2400x244')
        expect(pine.locator('p.warn')).to_have_count(0)
        assert planner.evaluate('warnBatches') == 2, 'fixed misfits were not cleared in one go'
        planner.fill('#editor [name=name]', 'Side')
        planner.keyboard.press('Escape')
        expect(planner.locator('#parts li .warn')).to_have_count(0)

        planner.locator('.stock-key button', has_text='Back panel').click()
        expect(planner.locator('.row.sel .nm')).to_have_text('Back panel')
        grain = planner.locator('#editor [name=grain]')
        expect(grain).to_be_checked()
        expect(planner.locator('#grain-help')).to_have_text('Unticked, the cutting plan may turn this piece a quarter turn to waste less.')
        planner.fill('#editor [name=width]', '2400')
        expect(groups.nth(0).locator('p.warn')).to_have_text('Back panel (1000 × 2400) is too wide for the 2440 × 1220 sheet with its grain along the length. Untick Keep the grain along the length for it, or pick a bigger stock size.')
        grain.uncheck()
        expect(groups.nth(0).locator('p.warn')).to_have_count(0)
        expect(planner.locator('.stock-key button', has_text='Back panel')).to_have_text('1 Back panel 2400 × 1000')
        planner.click('#undo')
        expect(grain).to_be_checked()
        planner.select_option('#field-species', 'mdf')
        expect(grain).not_to_be_checked()
        planner.click('#undo')
        planner.click('#undo')
        expect(planner.locator('#editor [name=width]')).to_have_value('800')

        planner.locator('#parts li').nth(1).locator('.row-main').click()
        note = planner.locator('#grain-note')
        expect(grain).to_have_attribute('aria-describedby', 'grain-help grain-note')
        expect(note).to_be_hidden()
        planner.fill('#editor [name=length]', '200')
        planner.fill('#editor [name=width]', '600')
        expect(note).to_be_visible()
        expect(note).to_have_text('The grain runs along the length (200 mm), this piece’s shorter side. If it should run the long way, make the longer side the length.')
        expect(note).not_to_have_attribute('aria-live', re.compile('.'))
        grain.uncheck()
        expect(note).to_be_hidden()
        grain.check()
        expect(note).to_be_visible()
        planner.select_option('#field-species', 'mdf')
        expect(note).to_be_hidden()
        planner.click('#undo')
        expect(note).to_be_visible()
        planner.fill('#editor [name=length]', '600')
        planner.fill('#editor [name=width]', '200')
        expect(note).to_be_hidden()
        planner.fill('#editor [name=length]', '200')
        planner.fill('#editor [name=width]', '600')
        expect(note).to_be_visible()
        planner.locator('#editor input[name=shape][value=disc]').check(force=True)
        expect(note).to_be_hidden()
        planner.locator('#editor input[name=shape][value=board]').check(force=True)
        expect(note).to_be_visible()
        planner.select_option('#units', 'in16')
        expect(note).to_contain_text('(7 7/8 in)')
        planner.select_option('#units', 'mm')
        planner.fill('#editor [name=length]', '1000')
        planner.fill('#editor [name=width]', '244')
        expect(note).to_be_hidden()
        planner.keyboard.press('Escape')

        planner.click('[data-add-shape=dowel]')
        expect(planner.locator('#grain-box')).to_be_hidden()
        expect(planner.locator('#plan-rods')).to_have_text('Dowels are bought as rod and are not laid out: 1 × ⌀30 × 450.')
        planner.click('#undo')
        planner.wait_for_timeout(300)
        planner.screenshot(path=str(HERE / 'plan-1280.png'))
        share = planner.evaluate('document.querySelector(".cut").getBoundingClientRect().height / innerHeight')
        assert share <= 0.61, f'the plan pane grew past 60vh: {share}'

        planner.reload()
        expect(planner.locator('#view-plan')).to_have_attribute('aria-pressed', 'true')
        expect(planner.locator('#plan')).to_be_visible()
        assert planner.evaluate('woodworkingPlanner.project.cutting') == {'kerf': 0, 'trim': 0, 'stock': {'pine:18': [{'length': 2400, 'width': 244, 'own': False}]}}
        with planner.expect_download() as download:
            planner.click('#save-file')
        planned = HERE / 'planned.json'
        download.value.save_as(planned)
        saved_plan = json.loads(planned.read_text())
        planned.unlink()
        assert saved_plan['version'] == 17 and saved_plan['cutting']['kerf'] == 0, saved_plan.get('cutting')
        assert all('grain' in part for part in saved_plan['parts'])
        planner.click('#view-list')
        expect(planner.locator('#plan')).to_be_hidden()
        expect(planner.locator('#cut-rows')).to_be_visible()
        planner.click('#view-plan')
        expect(planner.locator('#plan-totals')).to_contain_text('Buy 1 sheet and 3 boards')
        planner.set_viewport_size({'width': 400, 'height': 900})
        expect(planner.locator('#plan')).to_be_hidden()
        planner.click('.tabs [data-tab=parts]')
        for _ in range(3):
            planner.click('#add-phone')
        expect(planner.locator('#parts li')).to_have_count(10)
        planner.set_viewport_size({'width': 1280, 'height': 900})
        expect(planner.locator('#plan')).to_be_visible()
        expect(planner.locator('.stock-key button')).to_have_count(10)
        expect(planner.locator('#plan-totals')).to_contain_text('Buy 1 sheet and 4 boards')
        planner.click('#new-project')
        expect(planner.locator('#plan .empty')).to_have_text('No pieces yet. Add a piece and its cutting plan shows here.')
        expect(planner.locator('#plan-totals')).to_be_hidden()
        planner.close()

        long_wide = json.dumps({'format': 'woodworking-planner', 'version': 8, 'name': 'Rails', 'parts': [
            {'name': 'Long', 'length': 2600, 'width': 90, 'thickness': 18, 'species': 'pine'},
            {'name': 'Wide', 'length': 500, 'width': 300, 'thickness': 18, 'species': 'pine', 'x': 3000}],
            'joints': [], 'cutting': {'kerf': 3, 'trim': 0, 'stock': {'pine:18': [{'length': 3000, 'width': 194, 'own': False}]}}})

        def stock_page(width, scheme='light', project=long_wide):
            page = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900 if width > 720 else 800}, color_scheme=scheme)
            page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(URL)
            page.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(project)}); localStorage.setItem("woodworking-planner:cut-view", "plan")')
            page.reload()
            if width <= 720:
                page.click('.tabs [data-tab=cut]')
            expect(page.locator('section.stock-group')).to_have_count(1)
            return page

        stocked = stock_page(1280)
        group = stocked.locator('section.stock-group')
        rows = group.locator('.stock-row')
        note = group.locator('.stock-note')
        stock_of = lambda: stocked.evaluate('woodworkingPlanner.project.cutting.stock["pine:18"].map((s) => [s.length, s.width, s.own])')
        expect(group.locator('p.warn')).to_have_text('Wide (500 × 300) is bigger than the 3000 × 194 board. Pick a bigger stock size or make the piece smaller.')
        expect(stocked.locator('#parts li .warn', has_text='Doesn’t fit its stock')).to_have_count(1)
        warnings_box = '(node) => [getComputedStyle(node).display, node.getBoundingClientRect().width]'
        shown_display, shown_width = group.locator('.stock-warnings').evaluate(warnings_box)
        assert shown_display != 'none' and shown_width > 1, f'the misfit warnings are not shown: {shown_display}, {shown_width}'
        expect(stocked.locator('#rounded-note')).to_be_hidden()
        expect(rows.nth(0)).not_to_have_attribute('role', re.compile('.'))
        expect(rows.nth(0)).not_to_have_attribute('aria-label', re.compile('.'))
        spans = rows.nth(0).evaluate('(row) => [row.querySelector("select").getBoundingClientRect().width, row.getBoundingClientRect().width]')
        assert abs(spans[0] - spans[1]) < 0.5, f'the only stock size select does not span its row: {spans}'
        group.locator('.stock-add').click()
        expect(rows).to_have_count(2)
        for row in range(2):
            expect(rows.nth(row)).to_have_attribute('role', 'group')
            expect(group.get_by_role('group', name=f'Stock size {row + 1} of 2', exact=True).locator('.own input')).to_have_count(2)
        expect(rows.nth(1).locator('select')).to_be_focused()
        expect(rows.nth(1).locator('select')).to_have_value('2400x94')
        expect(note).to_have_text('Added 2400 × 94. 2 stock sizes.')
        expect(group.locator('.stock-list legend')).to_have_text('Stock sizes (mm)')
        expect(group.get_by_role('button', name='Remove stock size 3000 × 194', exact=True)).to_have_count(1)
        expect(group.get_by_role('button', name='Remove stock size 2400 × 94', exact=True)).to_have_count(1)
        expect(group.get_by_role('combobox', name='Stock size 1 of 2', exact=True)).to_have_value('3000x194')
        assert rows.nth(1).locator('option[value="3000x194"]').evaluate('(o) => o.disabled'), 'a size listed above is offered again'
        assert rows.nth(0).locator('option[value="2400x94"]').evaluate('(o) => o.disabled'), 'a size listed below is offered again'
        expect(group.locator('p.warn')).to_have_text('Wide (500 × 300) is bigger than every stock size listed. Add a bigger stock size or make the piece smaller.')
        expect(rows.nth(1).locator('.help')).to_have_text('Not needed for this plan.')
        expect(rows.nth(1).locator('.help')).to_be_visible()
        stocked.keyboard.press('Control+z')
        expect(rows).to_have_count(1)
        assert stock_of() == [[3000, 194, False]]
        expect(rows.nth(0)).not_to_have_attribute('role', re.compile('.'))
        group.locator('.stock-add').click()
        rows.nth(1).locator('select').select_option('2000x400')
        expect(group.locator('p.warn')).to_have_count(0)
        empty_display, empty_width = group.locator('.stock-warnings').evaluate(warnings_box)
        assert empty_display != 'none', 'the empty warnings status region left the accessibility tree, so its next warning may go unannounced'
        assert empty_width <= 1, f'the empty warnings region takes up room: {empty_width} px'
        expect(stocked.locator('#parts li .warn', has_text='Doesn’t fit its stock')).to_have_count(0)
        expect(group.locator('.stock-h .dim')).to_have_text(re.compile(r'^Buy 2 boards · 1 of 3000 × 194, 1 of 2000 × 400 · \d+% waste$'))
        expect(group.locator('figcaption')).to_have_text([re.compile(r'^Board 1 of 2 · 3000 × 194 · 1 piece · \d+% waste$'), re.compile(r'^Board 2 of 2 · 2000 × 400 · 1 piece · \d+% waste$')])
        expect(rows.locator('.help:visible')).to_have_count(0)
        drawn = group.locator('figure.stock-sheet svg rect.edge').evaluate_all('(edges) => edges.map((e) => [e.width.baseVal.value, e.height.baseVal.value])')
        assert abs(drawn[1][0] / drawn[0][0] - 2000 / 3000) < 0.01 and abs(drawn[1][1] / drawn[0][0] - 400 / 3000) < 0.01, f'the two boards are not drawn to one scale: {drawn}'
        group.locator('.stock-add').click()
        expect(rows).to_have_count(3)
        expect(rows.nth(2).locator('.help')).to_have_text('Not needed for this plan.')
        expect(rows.nth(2).locator('.help')).to_be_visible()
        rows.nth(2).get_by_role('button', name='Remove stock size 2400 × 94').click()
        expect(rows).to_have_count(2)
        expect(rows.nth(1).locator('select')).to_be_focused()
        expect(note).to_have_text('Removed 2400 × 94. 2 stock sizes left.')
        rows.nth(0).get_by_role('button').click()
        expect(rows).to_have_count(1)
        expect(rows.nth(0).locator('select')).to_be_focused()
        expect(note).to_have_text('Removed 3000 × 194. 1 stock size left.')
        stocked.keyboard.press('Control+z')
        expect(rows).to_have_count(2)
        for _ in range(2):
            group.locator('.stock-add').click()
        expect(rows).to_have_count(4)
        add = group.locator('.stock-add')
        expect(add).to_have_attribute('aria-disabled', 'true')
        expect(add).to_have_attribute('title', 'A wood can have 4 stock sizes at most. Remove one first.')
        add.click(force=True)
        expect(rows).to_have_count(4)
        expect(note).to_have_text('A wood can have 4 stock sizes at most. Remove one first.')
        assert stock_of() == [[3000, 194, False], [2000, 400, False], [2400, 94, False], [2400, 144, False]]
        rows.nth(3).locator('select').select_option('own')
        own_length, own_width = rows.nth(3).locator('.own input').nth(0), rows.nth(3).locator('.own input').nth(1)
        expect(group.get_by_role('group', name='Stock size 4 of 4', exact=True).locator('.own input:visible')).to_have_count(2)
        expect(own_width).to_have_value('144')
        own_length.fill('3000')
        expect(own_length).to_be_focused()
        assert stock_of()[3] == [3000, 144, True]
        own_width.fill('194')
        expect(rows.nth(3).locator('.own .field-error').nth(1)).to_have_text('That size is already in the list.')
        expect(own_width).to_have_attribute('aria-invalid', 'true')
        assert stock_of()[3] == [3000, 144, True]
        own_length.fill('2500.0')
        expect(own_length).to_be_focused()
        expect(own_width).to_have_value('194')
        expect(own_width).not_to_have_attribute('aria-invalid', 'true')
        assert stock_of()[3] == [2500, 194, True]
        stocked.keyboard.press('Tab')
        expect(own_length).to_have_value('2500')
        expect(stocked.locator('#rounded-note')).to_be_hidden()
        own_length.fill('96 1/32"')
        expect(stocked.locator('#rounded-note')).to_be_visible()
        own_length.fill('2500')
        expect(stocked.locator('#rounded-note')).to_be_hidden()
        with stocked.expect_download() as download:
            stocked.click('#save-file')
        listed_file = HERE / 'listed.json'
        download.value.save_as(listed_file)
        listed = json.loads(listed_file.read_text())
        listed_file.unlink()
        assert listed['version'] == 17 and listed['cutting']['stock']['pine:18'] == [
            {'length': 3000, 'width': 194, 'own': False}, {'length': 2000, 'width': 400, 'own': False},
            {'length': 2400, 'width': 94, 'own': False}, {'length': 2500, 'width': 194, 'own': True}], listed['cutting']
        stocked.reload()
        expect(rows).to_have_count(4)
        assert stock_of()[3] == [2500, 194, True]
        stocked.select_option('#units', 'in16')
        expect(rows.nth(1).locator('select option:checked')).to_have_text('≈ 78 3/4 × 15 3/4')
        rows.nth(2).locator('select').select_option('2400x244')
        expect(rows.nth(2).locator('select option:checked')).to_have_text('≈ 94 1/2 × 9 5/8')
        stocked.close()

        full = json.loads(long_wide)
        full['parts'].append({'name': 'Across', 'length': 100, 'width': 400, 'thickness': 18, 'species': 'pine', 'x': 4000})
        full['cutting']['stock']['pine:18'] = [{'length': 3000, 'width': 194, 'own': False}, {'length': 2400, 'width': 94, 'own': False}, {'length': 2400, 'width': 144, 'own': False}, {'length': 2400, 'width': 244, 'own': False}]
        limited = stock_page(1280, project=json.dumps(full))
        limited_group = limited.locator('section.stock-group')
        expect(limited_group.locator('.stock-row')).to_have_count(4)
        expect(limited_group.locator('p.warn', has_text=re.compile('^Wide'))).to_have_text('Wide (500 × 300) is bigger than every stock size listed. Replace one with a bigger stock size or make the piece smaller.')
        expect(limited_group.locator('p.warn', has_text=re.compile('^Across'))).to_have_text('Across (100 × 400) is too wide for every stock size listed with its grain along the length. Untick Keep the grain along the length for it, or replace one with a bigger stock size.')
        limited_group.get_by_role('button', name='Remove stock size 2400 × 94', exact=True).click()
        expect(limited_group.locator('.stock-row')).to_have_count(3)
        expect(limited_group.locator('p.warn', has_text=re.compile('^Wide'))).to_have_text('Wide (500 × 300) is bigger than every stock size listed. Add a bigger stock size or make the piece smaller.')
        expect(limited_group.locator('p.warn', has_text=re.compile('^Across'))).to_have_text('Across (100 × 400) is too wide for every stock size listed with its grain along the length. Untick Keep the grain along the length for it, or add a bigger stock size.')
        limited.close()

        three_rows = json.loads(long_wide)
        three_rows['cutting']['stock']['pine:18'] = [{'length': 3000, 'width': 194, 'own': False}, {'length': 2000, 'width': 400, 'own': False}, {'length': 2500, 'width': 144, 'own': True}]
        for width in (1280, 360, 320):
            for scheme in ('light', 'dark'):
                shown = stock_page(width, scheme, json.dumps(three_rows))
                expect(shown.locator('.stock-row')).to_have_count(3)
                expect(shown.locator('.stock-row .own:visible')).to_have_count(1)
                assert shown.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px three stock sizes scroll sideways'
                tall = shown.evaluate('[...document.querySelectorAll(".stock-row button, .stock-add")].map((b) => b.getBoundingClientRect().height)')
                if width < 1280:
                    assert min(tall) >= 36, f'at {width} px a stock button is under 36 px tall: {tall}'
                inside = shown.evaluate('''(() => {
                    const list = document.querySelector(".stock-list").getBoundingClientRect();
                    return [...document.querySelectorAll(".stock-list select, .stock-list button, .stock-list input")].every((n) => {
                        const r = n.getBoundingClientRect();
                        return r.width === 0 || (r.left >= list.left - 0.5 && r.right <= list.right + 0.5);
                    });
                })()''')
                assert inside, f'at {width} px a stock control runs out of its list'
                shown.wait_for_timeout(300)
                shown.locator('.cut').screenshot(path=str(HERE / f'plan-stock-{width}-{scheme}.png'))
                shown.close()

        for scheme, wood in (('light', 'walnut'), ('dark', 'spruce')):
            themed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900}, color_scheme=scheme)
            themed.on('pageerror', lambda e: errors.append(str(e)))
            themed.goto(URL)
            themed.evaluate('localStorage.setItem("woodworking-planner:cut-view", "plan")')
            themed.reload()
            for index in (3, 4):
                themed.locator('#parts li').nth(index).locator('.row-main').click()
                themed.select_option('#field-species', wood)
            themed.keyboard.press('Escape')
            expect(themed.locator('#plan')).to_be_visible()
            themed.wait_for_timeout(300)
            themed.locator('.cut').screenshot(path=str(HERE / f'plan-1280-{scheme}.png'))
            chips = themed.evaluate('[...document.querySelectorAll("figure.stock-sheet .piece-label")].every((g) => g.querySelector("rect.chip"))')
            assert chips, 'a piece label sits straight on the wood'
            themed.close()

        backdrop = '''(node) => {
            for (let at = node; at; at = at.parentElement) {
                const colour = getComputedStyle(at).backgroundColor;
                if (!/rgba\\(.*, 0\\)$/.test(colour) && colour !== 'transparent') return colour;
            }
            return getComputedStyle(document.body).backgroundColor;
        }'''
        for scheme in ('light', 'dark'):
            woods = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900}, color_scheme=scheme)
            woods.on('pageerror', lambda e: errors.append(str(e)))
            woods.goto(URL)
            woods.evaluate('localStorage.setItem("woodworking-planner:cut-view", "plan")')
            woods.reload()
            kinds = woods.evaluate('[...document.querySelectorAll("#field-species option")].map((o) => o.value)')
            assert len(kinds) == 7, kinds
            kinds.sort(key=lambda kind: kind != 'birchPlywood')
            for index, wood in enumerate(kinds):
                woods.locator('#parts li').nth(index).locator('.row-main').click()
                woods.select_option('#field-species', wood)
                swatch = woods.evaluate('(() => { const s = getComputedStyle(document.getElementById("wood-swatch")); return [s.borderTopColor, s.backgroundColor]; })()')
                assert contrast(*swatch) >= 3, f'{scheme}: the {wood} swatch border is lost on its colour: {swatch}'
            woods.keyboard.press('Escape')
            expect(woods.locator('section.stock-group')).to_have_count(7)
            for trim in ('0', '10'):
                woods.fill('#trim', trim)
                expect(woods.locator('figure.stock-sheet rect.trim')).to_have_count(7 if trim == '10' else 0)
                pieces = woods.evaluate('''[...document.querySelectorAll("figure.stock-sheet rect.piece")].map((r) => {
                    const sheet = r.ownerSVGElement.querySelector(".usable, .stock");
                    return [r.closest("section").dataset.group, getComputedStyle(r).stroke, getComputedStyle(r).fill, getComputedStyle(sheet).fill];
                })''')
                assert len(pieces) == 7, pieces
                for group, stroke, fill, sheet in pieces:
                    assert contrast(stroke, fill) >= 3, f'{scheme}, trim {trim}: the {group} outline is lost on its wood: {stroke} on {fill}'
                    assert max(contrast(fill, sheet), contrast(stroke, sheet)) >= 3, f'{scheme}, trim {trim}: the {group} piece is lost on its sheet'
            woods.fill('#trim', '0')
            woods.locator('.stock-key button').first.click()
            assert woods.evaluate('getComputedStyle(document.querySelector("figure.stock-sheet rect.piece.sel")).strokeWidth') == '3px'
            for index in range(7):
                row = woods.locator('#parts li').nth(index)
                for picked in (False, True):
                    if picked:
                        row.locator('.row-main').click()
                    else:
                        woods.keyboard.press('Escape')
                    stroke, fill = row.locator('.sil path').evaluate('(p) => [getComputedStyle(p).stroke, getComputedStyle(p).fill]')
                    under = row.locator('.sil').evaluate(backdrop)
                    where = f'{scheme}, row {index + 1}{" picked" if picked else ""}'
                    assert contrast(stroke, fill) >= 3, f'{where}: the silhouette outline is lost on its wood: {stroke} on {fill}'
                    assert max(contrast(fill, under), contrast(stroke, under)) >= 3, f'{where}: the silhouette is lost on its row'
            woods.close()

        for width in (360, 320):
            for scheme in ('light', 'dark'):
                handheld = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 800}, color_scheme=scheme)
                handheld.on('pageerror', lambda e: errors.append(str(e)))
                handheld.goto(URL)
                handheld.click('.tabs [data-tab=cut]')
                handheld.click('#view-plan')
                expect(handheld.locator('figure.stock-sheet')).to_have_count(4)
                heights = handheld.evaluate('[...document.querySelectorAll(".cut-view button, .stock-key button")].map((b) => b.getBoundingClientRect().height)')
                assert min(heights) >= 36, f'at {width} px a plan button is under 36 px tall: {min(heights)}'
                same_line = handheld.evaluate("""(() => {
                    const h = document.getElementById("cut-title").getBoundingClientRect(), s = document.querySelector(".cut-view").getBoundingClientRect();
                    const o = document.getElementById("overall").getBoundingClientRect();
                    return Math.abs(h.top + h.height / 2 - (s.top + s.height / 2)) < 4 && o.top >= s.bottom - 1;
                })()""")
                assert same_line, f'at {width} px the heading and the switch do not share a line with Overall below'
                assert handheld.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the plan scrolls sideways'
                expect(handheld.locator('.add-bar')).to_be_hidden()
                bottom_clear = '''(() => {
                    const strip = document.querySelector("#save-state.failed");
                    return strip ? strip.getBoundingClientRect().top : innerHeight;
                })()'''
                for failing in (False, True):
                    if failing:
                        handheld.evaluate('() => { Storage.prototype.setItem = () => { throw new Error("full") }; }')
                        handheld.fill('#kerf', '4')
                        expect(handheld.locator('#save-state')).to_have_text('Could not save in this browser')
                        expect(handheld.locator('#save-state')).to_be_visible()
                    handheld.evaluate('window.scrollTo(0, document.documentElement.scrollHeight)')
                    last = laid_out_box(handheld.locator('.stock-key button').last)
                    floor = handheld.evaluate(bottom_clear)
                    assert last['y'] + last['height'] <= floor - 16, f'at {width} px the last key button ends {floor - last["y"] - last["height"]:.0f} px above the bottom{" and the strip" if failing else ""}'
                    assert handheld.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the plan scrolls sideways'
                    handheld.evaluate('window.scrollTo(0, 0)')
                    handheld.focus('#view-list')
                    seen = 0
                    while handheld.evaluate('!!document.activeElement.closest(".cut")') and seen < 60:
                        covered = handheld.evaluate('''(() => {
                            const el = document.activeElement, r = el.getBoundingClientRect();
                            const strip = document.querySelector("#save-state.failed");
                            const bottom = strip ? strip.getBoundingClientRect().top : innerHeight;
                            const top = document.querySelector(".tabs").getBoundingClientRect().bottom;
                            return r.top - 1 >= top && r.bottom + 1 <= bottom ? null : `${el.id || el.textContent} at ${r.top}–${r.bottom}`;
                        })()''')
                        assert covered is None, f'at {width} px a focused plan control is not clear of the tabs and the bottom: {covered}'
                        handheld.keyboard.press('Tab')
                        seen += 1
                    assert seen > 10, f'at {width} px Tab left the plan after {seen} controls'
                handheld.click('#view-list')
                expect(handheld.locator('#cut-rows')).to_be_visible()
                expect(handheld.locator('.add-bar')).to_be_hidden()
                handheld.click('#view-plan')
                handheld.wait_for_timeout(300)
                handheld.screenshot(path=str(HERE / f'plan-{width}-{scheme}.png'), full_page=True)
                handheld.click('.tabs [data-tab=parts]')
                expect(handheld.locator('.add-bar')).to_be_visible()
                handheld.click('#add-phone')
                expect(handheld.locator('#editor')).to_be_visible()
                expect(handheld.locator('.add-bar')).to_be_visible()
                expect(handheld.locator('#parts li')).to_have_count(8)
                handheld.close()

        clipped_keys = '[...document.querySelectorAll(".stock-key button")].filter((b) => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1).map((b) => b.textContent)'
        long_name = 'Back panel for the left-hand wardrobe carcass, routed for the cable slot up top'
        assert len(long_name) <= 80
        keyed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        keyed.on('pageerror', lambda e: errors.append(str(e)))
        keyed.goto(URL)
        keyed.evaluate('localStorage.setItem("woodworking-planner:cut-view", "plan")')
        keyed.reload()
        keyed.locator('#parts li').first.locator('.row-main').click()
        keyed.fill('#editor [name=name]', long_name)
        keyed.keyboard.press('Escape')
        expect(keyed.locator('.stock-key button').first).to_have_text(f'1 {long_name} 1000 × 800')
        assert keyed.evaluate(clipped_keys) == [], 'at 1280 px a key button cuts off its label'
        keyed.add_style_tag(content='.stock-key button { font-size: 24px !important; }')
        assert keyed.evaluate(clipped_keys) == [], 'with text at 200% a key button cuts off its label'
        for width in (360, 320):
            keyed.set_viewport_size({'width': width, 'height': 800})
            keyed.click('.tabs [data-tab=cut]')
            expect(keyed.locator('#plan')).to_be_visible()
            assert keyed.evaluate(clipped_keys) == [], f'at {width} px with text at 200% a key button cuts off its label'
            assert keyed.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px a long key label scrolls the plan sideways'
            heights = keyed.evaluate('[...document.querySelectorAll(".stock-key button")].map((b) => b.getBoundingClientRect().height)')
            assert min(heights) >= 36, f'at {width} px a key button is under 36 px tall: {min(heights)}'
        keyed.close()

        fingers = browser.new_context(locale='en-GB', viewport={'width': 360, 'height': 800}, has_touch=True, is_mobile=True)
        flicked = fingers.new_page()
        flicked.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        flicked.on('pageerror', lambda e: errors.append(str(e)))
        touch = fingers.new_cdp_session(flicked)
        def stroke(path):
            touch.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': path[0][0], 'y': path[0][1]}]})
            for x, y in path[1:]:
                touch.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y}]})
            touch.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        def centre(locator):
            spot = laid_out_box(locator)
            return spot['x'] + spot['width'] / 2, spot['y'] + spot['height'] / 2
        def tap(locator):
            stroke([centre(locator)])
        flicked.goto(URL)
        expect(flicked.locator('#parts li')).to_have_count(7)
        outline = flicked.locator('#outline-dialog')
        flicked.locator('.add-bar [data-add-shape=free]').click()
        expect(outline).to_be_visible()
        flicked.click('#outline-draw')
        middle_x, middle_y = centre(flicked.locator('#outline-svg'))
        reach = laid_out_box(flicked.locator('#outline-svg'))['width'] / 3
        stroke([(middle_x + reach * math.cos(k * math.pi / 12), middle_y + reach * math.sin(k * math.pi / 12)) for k in range(25)])
        expect(flicked.locator('#outline-draw')).to_have_attribute('aria-pressed', 'false')
        drawn = flicked.evaluate('woodworkingPlanner.project.parts.at(-1).points.length')
        drawn_rows = flicked.locator('#outline-points li').count()
        tap(flicked.locator('#outline-done'))
        expect(outline).to_be_hidden()
        kept = flicked.evaluate('woodworkingPlanner.project.parts.at(-1).points')
        assert len(kept) == drawn_rows and any(point['bend'] for point in kept), f'Done right after a drawn stroke did not keep the drawn outline: {kept} (was {drawn} points before Done)'
        flicked.click('#edit-outline')
        expect(outline).to_be_visible()
        point_x, point_y = centre(flicked.locator('#outline-svg circle.pt').first)
        stroke([(point_x - k * 2, point_y - k) for k in range(25)])
        tap(flicked.locator('#outline-done'))
        expect(outline).to_be_hidden()
        flicked.click('#edit-outline')
        expect(outline).to_be_visible()
        miss_x, miss_y, clearance = flicked.evaluate('''() => {
            const svg = document.querySelector('#outline-svg');
            const box = svg.getBoundingClientRect();
            const marks = [...svg.querySelectorAll('circle.pt, polygon.bend-handle')].map((mark) => {
                const spot = mark.getBoundingClientRect();
                return [spot.x + spot.width / 2, spot.y + spot.height / 2];
            });
            let best = [0, 0, -1];
            for (let x = box.left + 30; x <= box.right - 80; x += 5) {
                for (let y = box.top + 30; y <= box.bottom - 30; y += 5) {
                    const gap = Math.min(...marks.map(([mx, my]) => Math.hypot(mx - x, my - y)));
                    if (gap > best[2]) best = [x, y, gap];
                }
            }
            return best;
        }''')
        assert clearance > 60, f'no spot on the drawing is clear of every point and bend handle: {clearance}'
        stroke([(miss_x + k * 2, miss_y) for k in range(25)])
        tap(flicked.locator('#outline-done'))
        expect(outline).to_be_hidden()
        flicked.click('.tabs [data-tab=parts]')
        view_x, view_y = centre(flicked.locator('#viewport canvas'))
        stroke([(view_x - 60 + k * 5, view_y) for k in range(25)])
        tap(flicked.locator('.tabs [data-tab=edit]'))
        expect(flicked.locator('main')).to_have_attribute('data-tab', 'edit')
        flicked.click('.tabs [data-tab=parts]')
        flicked.evaluate('woodworkingPlanner.select(null)')
        expect(flicked.locator('.row.sel')).to_have_count(0)
        flicked.wait_for_timeout(400)
        tap(flicked.locator('#viewport canvas'))
        expect(flicked.locator('.row.sel')).to_have_count(1)
        fingers.close()

        balked = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        balked.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        balked.on('pageerror', lambda e: errors.append(str(e)))
        balked.goto(URL)
        expect(balked.locator('#parts li')).to_have_count(7)
        refused_row = lambda index: balked.locator('#parts li').nth(index).locator('.row-main')
        editor_note = balked.locator('#editor-note')
        parts_note = balked.locator('#parts-note')
        refused_row(0).click()
        balked.fill('#editor [name=x]', '10000')
        balked.focus('#lock')
        balked.keyboard.press('ArrowRight')
        expect(editor_note).to_have_text('That would move Back panel past ±10000 mm.')
        assert balked.evaluate('woodworkingPlanner.project.parts[0].x') == 10000
        editor_note.evaluate(WATCH_NOTE)
        balked.keyboard.press('ArrowRight')
        balked.wait_for_function(REREAD)
        expect(editor_note).to_have_text('That would move Back panel past ±10000 mm.')
        def held_once(key, note, message):
            note.evaluate(WATCH_NOTE)
            balked.keyboard.down(key)
            balked.wait_for_function(REREAD)
            expect(note).to_have_text(message)
            balked.evaluate('noteSeen.length = 0')
            for _ in range(3):
                balked.keyboard.down(key)
                balked.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))')
            balked.keyboard.up(key)
            assert balked.evaluate('noteSeen') == [], f'holding {key} re-announced "{message}" on every key repeat'
            expect(note).to_have_text(message)
        held_once('ArrowRight', editor_note, 'That would move Back panel past ±10000 mm.')
        refused_row(0).focus()
        balked.keyboard.press('r')
        expect(parts_note).to_have_text('That would turn Back panel past ±10000 mm.')
        assert balked.evaluate('woodworkingPlanner.project.parts[0].x') == 10000
        held_once('r', parts_note, 'That would turn Back panel past ±10000 mm.')
        balked.keyboard.press('Control+z')
        refused_row(3).click()
        balked.click('#joint-add-open')
        balked.select_option('#joint-other', label='Side')
        balked.select_option('#joint-kind', 'screws')
        balked.click('#joint-add-ok')
        side_index = balked.evaluate('(() => { const { parts, joints } = woodworkingPlanner.project; return parts.findIndex((p) => p.id === joints[0].to) })()')
        refused_row(side_index).click()
        balked.click('#lock')
        turn = balked.locator('[data-rotate=y]')
        expect(turn).to_have_attribute('aria-disabled', 'true')
        expect(turn).to_have_attribute('title', 'Side is locked. Unlock it first to turn it.')
        refused_row(side_index).focus()
        balked.keyboard.press('r')
        expect(parts_note).to_have_text('Side is locked. Unlock it first to turn it.')
        expect(editor_note).to_have_text('')
        held_once('Delete', parts_note, 'Side is locked. Unlock it first to delete it.')
        pinned = 'Bottom is joined to Side, which is locked. Unlock Side first.'
        refused_row(3).click()
        expect(turn).to_have_attribute('aria-disabled', 'true')
        expect(turn).to_have_attribute('title', pinned)
        expect(balked.locator('[data-rotate=x]')).to_have_attribute('title', pinned)
        expect(balked.locator('[data-rotate=z]')).to_have_attribute('aria-disabled', 'true')
        before = balked.evaluate('JSON.stringify(woodworkingPlanner.project.parts)')
        turn.click(force=True)
        expect(editor_note).to_have_text(pinned)
        refused_row(3).focus()
        balked.keyboard.press('ArrowRight')
        expect(parts_note).to_have_text(pinned)
        expect(editor_note).to_have_text('')
        assert balked.evaluate('JSON.stringify(woodworkingPlanner.project.parts)') == before, 'a pinned piece moved'
        refused_row(side_index).click()
        balked.click('#lock')
        refused_row(3).click()
        expect(turn).not_to_have_attribute('aria-disabled', 'true')
        expect(turn).to_have_attribute('title', 'Turn 90° flat, around the vertical (R)')
        balked.evaluate('woodworkingPlanner.select(null)')
        expect(turn).to_be_disabled()
        balked.close()

        walled = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        walled.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        walled.on('pageerror', lambda e: errors.append(str(e)))
        walled.goto(URL)
        expect(walled.locator('#parts li')).to_have_count(7)
        expect(walled.locator('#snap')).to_have_attribute('aria-pressed', 'true')
        walled.click('.view-tools [data-view=front]')
        walled.locator('#parts li').nth(4).locator('.row-main').click()
        walled.wait_for_timeout(300)
        walled_view = laid_out_box(walled.locator('#viewport canvas'))
        def walled_spot():
            for fy in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]:
                for fx in [0.5, 0.4, 0.6, 0.3, 0.7]:
                    x, y = walled_view['x'] + walled_view['width'] * fx, walled_view['y'] + walled_view['height'] * fy
                    walled.mouse.move(x, y)
                    if walled.evaluate('document.querySelector("#viewport canvas").style.cursor') == 'grab':
                        return x, y
            raise AssertionError('the picked shelf is nowhere in the 3D view')
        overlapping = walled.locator('#parts li').filter(has_text='Overlaps another piece')
        for alt in (False, True):
            spot = walled_spot()
            left_side = walled.evaluate('woodworkingPlanner.project.parts[1].x')
            walled.mouse.move(*spot)
            walled.mouse.down()
            if alt:
                walled.keyboard.down('Alt')
            pushed_in = walled.evaluate('woodworkingPlanner.project.parts[4].x')
            walled.mouse.move(spot[0] - 60, spot[1], steps=10)
            walled.mouse.up()
            if alt:
                walled.keyboard.up('Alt')
            shelf_x = walled.evaluate('woodworkingPlanner.project.parts[4].x')
            if alt:
                assert shelf_x < pushed_in - 18, f'with Alt the shelf should go into the side: {shelf_x}'
                expect(overlapping).not_to_have_count(0)
            else:
                assert shelf_x == left_side + 18, f'with Snap the shelf should stay flush against the side: {shelf_x}'
                expect(overlapping).to_have_count(0)
        walled.close()

        picked = '(field) => woodworkingPlanner.project.parts.find((each) => document.getElementById("part-" + each.id).classList.contains("sel"))[field]'
        typed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        typed.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        typed.on('pageerror', lambda e: errors.append(str(e)))
        typed.goto(URL)
        typed.locator('#parts li').first.locator('.row-main').click()
        length = typed.locator('#editor [name=length]')
        expect(length).to_have_attribute('type', 'text')
        expect(length).to_have_attribute('inputmode', 'decimal')
        length.fill('3 1/2"')
        assert typed.evaluate(picked, 'length') == 88.9, 'an inch length typed in millimetres is not kept exactly'
        expect(length).to_have_value('3 1/2"')
        typed.keyboard.press('Tab')
        expect(length).to_have_value('88.9')
        length.fill('')
        length.press_sequentially('3 1/')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        assert typed.evaluate(picked, 'length') == 3, 'a half-typed fraction was not left alone'
        length.press_sequentially('2')
        assert typed.evaluate(picked, 'length') == 3.5
        length.fill('abc')
        expect(length).to_have_attribute('aria-invalid', 'true')
        expect(typed.locator('#length-error')).to_have_text('Enter a length such as 89, 89.5 or 3 1/2".')
        typed.keyboard.press('Tab')
        expect(length).to_have_value('abc')
        length.fill('612.345')
        typed.keyboard.press('Tab')
        expect(length).to_have_value('612.3')
        assert typed.evaluate(picked, 'length') == 612.3, 'the form did not round a millimetre length to 0.1 mm'
        length.focus()
        typed.keyboard.press('ArrowUp')
        expect(length).to_have_value('613.3')
        assert typed.evaluate(picked, 'length') == 613.3
        typed.keyboard.press('ArrowDown')
        typed.keyboard.press('ArrowDown')
        assert typed.evaluate(picked, 'length') == 611.3
        x = typed.locator('#editor [name=x]')
        x.fill('')
        x.press_sequentially('3 1')
        typed.keyboard.press('Tab')
        expect(x).to_have_attribute('aria-invalid', 'true')
        expect(typed.locator('#x-error')).to_have_text('Enter a length such as 89, 89.5 or 3 1/2".')
        typed.click('#view-plan')
        typed.fill('#kerf', '1/8"')
        assert typed.evaluate('woodworkingPlanner.project.cutting.kerf') == 3.175, 'a 1/8 in kerf is not kept'
        typed.keyboard.press('Tab')
        expect(typed.locator('#kerf')).to_have_value('3.2')
        typed.fill('#kerf', '11')
        expect(typed.locator('#kerf-error')).to_have_text('Enter a kerf from 0 to 10.')
        typed.close()

        pointed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        pointed.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        pointed.on('pageerror', lambda e: errors.append(str(e)))
        pointed.goto(URL)
        pointed.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        pointed.locator('#parts li').first.locator('.row-main').click()
        length = pointed.locator('#editor [name=length]')
        length.fill('6\'-3"')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        assert pointed.evaluate(picked, 'length') == 1905, 'feet and inches joined by a hyphen are not kept'
        pointed.keyboard.press('Tab')
        expect(length).to_have_value('75')
        length.fill('3.')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        pointed.keyboard.press('Tab')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        expect(length).to_have_value('3')
        assert pointed.evaluate(picked, 'length') == 76.2, 'a length with a trailing point is not kept'
        pointed.close()
        pointed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        pointed.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        pointed.on('pageerror', lambda e: errors.append(str(e)))
        pointed.goto(URL)
        pointed.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        pointed.click('#new-project')
        for _ in range(3):
            pointed.click('#add')
        pointed.locator('#parts li').nth(1).locator('.row-main').click()
        pointed.fill('#editor [name=x]', '0')
        pointed.fill('#editor [name=y]', '3/4')
        pointed.click('#joint-add-open')
        pointed.select_option('#joint-kind', 'screws')
        pointed.click('#joint-add-ok')
        gauge = pointed.locator('details.joint[open]').get_by_label('Gauge', exact=True)
        gauge.fill('10')
        expect(gauge).to_have_value('10')
        gauge.fill('8.')
        expect(gauge).not_to_have_attribute('aria-invalid', 'true')
        pointed.keyboard.press('Tab')
        expect(gauge).not_to_have_attribute('aria-invalid', 'true')
        expect(gauge).to_have_value('#8')
        assert pointed.evaluate('woodworkingPlanner.project.joints[0].diameter') == 4
        pointed.close()

        capped_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Capped', 'joints': [], 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10},
            {'name': 'Far leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x', 'x': 645},
            {'name': 'Cap', 'length': 45, 'width': 45, 'thickness': 18, 'pose': '+z+x+y', 'x': 645, 'y': 700},
            {'name': 'Brace', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 100, 'z': 10}]})
        capped = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        capped.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        capped.on('pageerror', lambda e: errors.append(str(e)))
        capped.goto(URL)
        capped.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(capped_file)})')
        capped.reload()
        def pick(name):
            row = capped.locator('#parts li').filter(has=capped.locator('.nm', has_text=re.compile(f'^{name}$')))
            if 'sel' not in (row.get_attribute('class') or '').split():
                row.locator('.row-main').click()
            expect(row).to_have_class(re.compile(r'\bsel\b'))

        card_of = lambda title: capped.locator('details.joint').filter(has=capped.locator('summary', has_text=title))

        def refused(title, field, typed, message):
            card = card_of(title)
            if card.get_attribute('open') is None:
                card.locator('summary').click()
            control = card.locator(f'[data-jf={field}]')
            control.fill(typed)
            expect(card.locator('.joint-error')).to_have_text(message)
            expect(control).to_have_attribute('aria-invalid', 'true')
            expect(control).to_have_value(typed)

        def accepted(title, field, typed):
            control = card_of(title).locator(f'[data-jf={field}]')
            control.fill(typed)
            expect(control).not_to_have_attribute('aria-invalid', 'true')

        for piece, kind, other in [('Rail', 'tenon', 'Leg'), ('Rail', 'screws', 'Far leg'), ('Cap', 'nails', 'Far leg')]:
            pick(piece)
            capped.click('#joint-add-open')
            capped.select_option('#joint-kind', kind)
            capped.select_option('#joint-other', label=other)
            capped.click('#joint-add-ok')
        refused('Nails', 'diameter', '25', 'Enter a size above 0, up to 20 mm.')
        pick('Rail')
        refused('Mortise and tenon', 'length', '20000', 'Enter a length up to 45, the depth of Leg there, or tick Through tenon.')
        refused('Mortise and tenon', 'length', '0', 'Enter a size above 0, up to 10000 mm.')
        refused('Screws', 'length', '600', 'Enter a size above 0, up to 500 mm.')
        accepted('Screws', 'length', '40')
        refused('Screws', 'count', '600', 'Enter a whole number from 1 to 500.')
        refused('Screws', 'count', '0', 'Enter a whole number from 1 to 500.')
        accepted('Screws', 'count', '4')
        pick('Brace')
        capped.click('#joint-add-open')
        capped.select_option('#joint-kind', 'bracket')
        capped.select_option('#joint-other', label='Leg')
        capped.click('#joint-add-ok')
        refused('Angle bracket', 'screwsEach', '150', 'Enter a whole number from 0 to 100.')
        refused('Angle bracket', 'screwsEach', '-1', 'Enter a whole number from 0 to 100.')
        accepted('Angle bracket', 'screwsEach', '4')
        pick('Rail')
        capped.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        refused('Screws', 'length', '600mm', 'Enter a size above 0, up to 19 5/8 in.')
        accepted('Screws', 'length', '40mm')
        refused('Screws', 'diameter', '30mm', 'Enter a gauge #3, #4, #6, #8, #9, #10, #12 or #14, or a diameter above 0, up to 20 mm.')
        pick('Brace')
        refused('Angle bracket', 'screwDiameter', '30mm', 'Enter a gauge #3, #4, #6, #8, #9, #10, #12 or #14, or a diameter above 0, up to 20 mm.')
        pick('Cap')
        refused('Nails', 'diameter', '25', 'Enter a size above 0, up to 20 mm.')
        capped.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        pick('Leg')
        capped.fill('#editor [name=thickness]', '30')
        assert capped.evaluate('woodworkingPlanner.project.parts[0].thickness') == 30
        refused('Mortise and tenon', 'length', '20000', 'Enter a size above 0, up to 10000 mm.')
        capped.close()

        drawn = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        drawn.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        drawn.on('pageerror', lambda e: errors.append(str(e)))
        drawn.goto(URL)
        drawn.evaluate('localStorage.setItem("woodworking-planner:cut-view", "plan")')
        drawn.reload()
        sheet = drawn.locator('.stock-group').first.locator('figure.stock-sheet').first
        drawing_texts = lambda: drawn.evaluate('[...document.querySelectorAll("figure.stock-sheet svg text")].map((t) => t.textContent)')
        expect(sheet.locator('.piece-label text.mono')).to_have_count(1)
        assert not any('≈' in text for text in drawing_texts()), f'a millimetre drawing shows ≈: {drawing_texts()}'
        drawn.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(sheet.locator('.piece-label text.mono')).to_have_text(re.compile(r'^≈ \d'))
        offcut_texts = sheet.locator('text.note').all_text_contents()
        assert offcut_texts and all(text.startswith('≈ ') for text in offcut_texts), f'an offcut label rounded to 1/16 in has no ≈: {offcut_texts}'
        expect(drawn.locator('#rounded-note')).to_be_visible()

        drawn.click('#new-project')
        drawn.click('#add')
        drawn.select_option('#field-species', 'birchPlywood')
        drawn.fill('#editor [name=width]', '16')
        drawn.fill('#kerf', '1/8')
        drawn.locator('.stock-group select').first.select_option('own')
        drawn.locator('.stock-group .own input').first.fill('96')
        drawn.locator('.stock-group .own input').nth(1).fill('48')
        expect(drawn.locator('.stock-h').first).to_contain_text('96 × 48')
        expect(sheet.locator('text.note')).not_to_have_count(0)
        assert not any('≈' in text for text in drawing_texts()), f'an inch project on an inch sheet shows ≈ in its drawing: {drawing_texts()}'
        drawn.close()

        tenon = {'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True}
        twins_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Twins', 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Top rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10},
            {'name': 'Low rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 300, 'z': 10},
            {'name': 'Far leg', 'length': 700, 'width': 45, 'thickness': 45.02, 'pose': '+y+z+x', 'x': 645}],
            'joints': [tenon, {**tenon, 'part': 2, 'length': 30.5},
                       {'kind': 'screws', 'part': 1, 'to': 3, 'count': 2, 'diameter': 4, 'length': 40, 'glued': False},
                       {'kind': 'screws', 'part': 2, 'to': 3, 'count': 2, 'diameter': 4, 'length': 40.3, 'glued': False}]})
        twins = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        twins.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        twins.on('pageerror', lambda e: errors.append(str(e)))
        twins.goto(URL)
        exact_lines = lambda table: twins.evaluate(f'[...document.querySelectorAll("{table} .shape-note")].map((n) => n.textContent).filter((t) => t.startsWith("Exact, in mm: "))')
        cut_from = lambda: twins.evaluate('[...document.querySelectorAll("#cut-rows tr")].map((tr) => tr.children[1].firstChild.textContent)')
        expect(twins.locator('#parts li')).to_have_count(7)
        example_rows = twins.locator('#cut-rows tr').count()
        assert example_rows > 0
        for unit in ['mm', 'in16', 'in32']:
            twins.get_by_role('combobox', name='Units', exact=True).select_option(unit)
            expect(twins.locator('#cut-rows tr')).to_have_count(example_rows)
            assert exact_lines('#cut-rows') == [] and exact_lines('#hardware-rows') == [], f'the example has look-alike rows in {unit}'
        twins.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        twins.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(twins_file)})')
        twins.reload()
        expect(twins.locator('#parts li')).to_have_count(4)
        expect(twins.locator('#cut-rows tr')).to_have_count(4)
        assert exact_lines('#cut-rows') == [], f'rows that read differently in mm got an exact line: {exact_lines("#cut-rows")}'
        assert exact_lines('#hardware-rows') == [], f'hardware rows that read differently in mm got an exact line: {exact_lines("#hardware-rows")}'
        for unit in ['in16', 'in32', 'mm']:
            twins.get_by_role('combobox', name='Units', exact=True).select_option(unit)
            expect(twins.locator('#cut-rows tr')).to_have_count(4)
        twins.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        rails = [text for text in cut_from() if '24\u00a013/16' in text]
        assert len(rails) == 2 and rails[0] == rails[1], f'the two rails do not read the same in inches: {cut_from()}'
        assert sorted(exact_lines('#cut-rows')) == ['Exact, in mm: 630 × 80 × 24 · Length includes a 30 tenon', 'Exact, in mm: 630.5 × 80 × 24 · Length includes a 30.5 tenon'], exact_lines('#cut-rows')
        assert sorted(exact_lines('#hardware-rows')) == ['Exact, in mm: 4 × 40', 'Exact, in mm: 4 × 40.3'], exact_lines('#hardware-rows')
        twins.click('#view-plan')
        expect(twins.locator('.stock-h .jn')).to_have_count(3)
        assert sorted(twins.locator('.stock-h .jn').all_text_contents()) == ['Pine · ≈ 15/16 in', 'Pine · ≈ 1\u00a03/4 in (45 mm)', 'Pine · ≈ 1\u00a03/4 in (45.02 mm)'], twins.locator('.stock-h .jn').all_text_contents()
        twins.click('#view-list')
        twins.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        twins.click('#view-plan')
        expect(twins.locator('.stock-h .jn')).to_have_count(3)
        assert sorted(twins.locator('.stock-h .jn').all_text_contents()) == ['Pine · 24 mm', 'Pine · 45 mm', 'Pine · ≈ 45 mm (45.02 mm)'], twins.locator('.stock-h .jn').all_text_contents()
        corner = lambda x, y: {'x': x, 'y': y, 'bend': 0}
        wings_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Wings', 'joints': [], 'parts': [
            {'name': 'Left wing', 'shape': 'free', 'thickness': 18, 'points': [corner(0, 0), corner(300, 0), corner(300, 200), corner(0, 100)]},
            {'name': 'Right wing', 'shape': 'free', 'thickness': 18, 'points': [corner(0, 0), corner(300, 0), corner(300, 100), corner(0, 200)]}]})
        twins.click('#view-list')
        twins.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(wings_file)})')
        twins.reload()
        expect(twins.locator('#cut-rows tr')).to_have_count(2)
        for unit in ['mm', 'in16', 'in32']:
            twins.get_by_role('combobox', name='Units', exact=True).select_option(unit)
            wings = cut_from()
            assert len(wings) == 2 and wings[0] == wings[1], f'the mirrored free shapes do not read the same in {unit}: {wings}'
            assert exact_lines('#cut-rows') == [], f'rows whose exact sizes are the same got an exact line in {unit}: {exact_lines("#cut-rows")}'
        twins.close()

        inch = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        inch.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        inch.on('pageerror', lambda e: errors.append(str(e)))
        inch.goto(URL)
        inch.reload()
        units = inch.get_by_role('combobox', name='Units', exact=True)
        expect(units).to_have_value('mm')
        expect(inch.locator('#menu-toggle')).to_have_attribute('aria-label', 'Undo, files, units and more')
        mm_texts = inch.evaluate('[...document.querySelectorAll("#parts .dim, #cut-rows td, #hardware-rows td, #overall, .cut-list th")].map((n) => n.textContent)')
        inch.locator('#parts li').first.locator('.row-main').click()
        mm_chip = inch.text_content('#view-sel')
        units.select_option('in16')
        expect(inch.locator('#overall')).to_have_text('Overall ≈ 31\u00a01/2 wide × 39\u00a03/8 high × 9\u00a013/16 deep (in)')
        expect(inch.locator('.cut-list:not(.hardware-list) th').nth(1)).to_have_text('Cut from (in)')
        expect(inch.locator('.hardware-list th').nth(2)).to_have_text('Size (in)')
        expect(inch.locator('#editor legend').nth(1)).to_have_text('Size (in)')
        expect(inch.locator('#editor [name=length]')).to_have_attribute('inputmode', 'text')
        expect(inch.locator('#editor [name=length]')).to_have_value('39 3/8')
        expect(inch.locator('#editor .help').filter(has_text='Arrow keys')).to_contain_text('nudge it 1/2 in (Shift: 1/16 in)')
        assert '1/2 in grid' in inch.get_attribute('#snap', 'title')
        assert inch.evaluate('localStorage.getItem("woodworking-planner:units")') == 'in16'
        inch.reload()
        expect(inch.get_by_role('combobox', name='Units', exact=True)).to_have_value('in16')
        expect(inch.locator('#overall')).to_contain_text('(in)')
        inch.locator('#parts li').first.locator('.row-main').click()
        before = inch.evaluate('woodworkingPlanner.project.parts[0].x')
        inch.locator('#viewport canvas').focus()
        inch.keyboard.press('Shift+ArrowRight')
        assert abs(inch.evaluate('woodworkingPlanner.project.parts[0].x') - before - 25.4 / 16) < 1e-6, 'Shift+arrow did not nudge 1/16 in'
        inch.keyboard.press('ArrowRight')
        assert abs(inch.evaluate('woodworkingPlanner.project.parts[0].x') - before - 25.4 / 16 - 12.7) < 1e-6, 'an arrow did not nudge 1/2 in'
        inch.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        inch.keyboard.press('Escape')
        inch.click('#starter')
        inch.locator('#parts li').first.locator('.row-main').click()
        assert inch.evaluate('[...document.querySelectorAll("#parts .dim, #cut-rows td, #hardware-rows td, #overall, .cut-list th")].map((n) => n.textContent)') == mm_texts, 'switching back to mm did not restore the millimetre texts'
        assert inch.text_content('#view-sel') == mm_chip
        inch.close()

        blocked = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        blocked.add_init_script('Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } })')
        blocked.on('pageerror', lambda e: errors.append(str(e)))
        blocked.goto(URL)
        expect(blocked.locator('#parts li')).to_have_count(7)
        expect(blocked.get_by_role('combobox', name='Units', exact=True)).to_have_value('mm')
        blocked.get_by_role('combobox', name='Units', exact=True).select_option('in32')
        expect(blocked.locator('#overall')).to_contain_text('(in)')
        blocked.close()

        board_at = lambda name, length, width, pose, thickness=18, **at: {'name': name, 'length': length, 'width': width, 'thickness': thickness, 'pose': pose, **at}
        plate_on = lambda kind, part, to, **size: {'kind': kind, 'part': part, 'to': to, 'screwsEach': 4, 'screwDiameter': 3.5, 'screwLength': 16, 'face': '-z', 'glued': False, **size}
        pick_on = lambda page, name: page.locator('#parts li').filter(has=page.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.row-main').click()
        def opened_with(name, parts, joints):
            page = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
            page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(URL)
            saved = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': name, 'parts': parts, 'joints': joints})
            page.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(saved)})')
            page.reload()
            expect(page.locator('#parts li')).to_have_count(len(parts))
            return page
        def picked_spot(page):
            canvas_box = laid_out_box(page.locator('#viewport canvas'))
            for fy in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]:
                for fx in [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]:
                    x, y = canvas_box['x'] + canvas_box['width'] * fx, canvas_box['y'] + canvas_box['height'] * fy
                    page.mouse.move(x, y)
                    if page.evaluate('document.querySelector("#viewport canvas").style.cursor') == 'grab':
                        return x, y
            raise AssertionError('the picked piece is nowhere in the 3D view')

        plated = opened_with('Plates', [
            board_at('Short rail', 30, 60, '+x+y+z'), board_at('Next rail', 400, 60, '+x+y+z', x=30),
            board_at('Left rail', 400, 60, '+x+y+z', x=1000), board_at('Right rail', 400, 60, '+x+y+z', x=1400)], [
            plate_on('mendingPlate', 1, 0, count=1, length=63, width=12), plate_on('mendingPlate', 3, 2, count=1, length=80, width=16, screwLength=20)])
        plate_warning = lambda name: plated.locator('#parts li').filter(has=plated.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.warn')
        for name in ['Short rail', 'Next rail']:
            expect(plate_warning(name)).to_have_text('Plate too long')
        for name in ['Left rail', 'Right rail']:
            expect(plate_warning(name)).to_have_text('Fixing too long')
        plated.evaluate('localStorage.clear()')
        plated.close()

        unlined = opened_with('Unlined', [board_at('Rail', 400, 60, '+x+y+z'), board_at('Offset rail', 400, 60, '+x+y+z', x=400, y=5, z=5)], [
            plate_on('mendingPlate', 1, 0, count=1, length=80, width=16)])
        pick_on(unlined, 'Offset rail')
        unlined.locator('details.joint summary').click()
        no_face = unlined.locator('details.joint [data-jf=face]')
        expect(no_face).to_have_attribute('aria-disabled', 'true')
        described = no_face.get_attribute('aria-describedby')
        assert described, 'a face list refused for want of a face should point at the warning that says why'
        warning = unlined.locator('details.joint .joint-body > .warn')
        expect(warning).to_have_text(re.compile('^A mending plate needs one flat face running across both pieces'))
        assert unlined.evaluate(f'document.getElementById({json.dumps(described)})?.textContent') == warning.text_content()
        expect(no_face).to_have_attribute('title', warning.text_content())
        unlined.fill('#editor [name=thickness]', '13')
        expect(no_face).not_to_have_attribute('aria-disabled', 'true')
        expect(no_face).not_to_have_attribute('aria-describedby', re.compile('.'))
        expect(no_face).not_to_have_attribute('title', re.compile('.'))
        unlined.evaluate('localStorage.clear()')
        unlined.close()

        resting = opened_with('Door and wall', [
            board_at('Side', 1000, 244, '+y+z+x'), board_at('Door', 800, 400, '+y-x+z', z=244),
            board_at('Wall', 82, 100, '+x+y+z', thickness=456, x=-100, z=244)], [])
        pick_on(resting, 'Door')
        resting.click('#joint-add-open')
        resting.select_option('#joint-kind', 'hinge')
        resting.select_option('#joint-other', label='Side')
        resting.click('#joint-add-ok')
        door_card = resting.locator('details.joint')
        door_open = lambda: resting.evaluate('woodworkingPlanner.project.joints[0].open')
        view_note = resting.locator('#view-note')
        expect(view_note).to_have_attribute('aria-live', 'polite')
        expect(view_note).to_have_class('vh')
        view_note.evaluate(WATCH_NOTE)
        said = lambda: resting.evaluate('noteSeen.filter(Boolean)')
        door_card.locator('[data-jf-act=open-full]').click()
        expect(view_note).to_have_text('Door stopped by Wall at 90°.')
        expect(door_card.locator('.stop-note')).to_have_text('Stopped by Wall at 90°. The hinge itself opens to 180°.')
        expect(door_card.locator('.stop-note')).not_to_have_attribute('aria-live', re.compile('.'))
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'], said()
        pick_on(resting, 'Side')
        pick_on(resting, 'Door')
        expect(door_card.locator('.stop-note')).to_have_text('Stopped by Wall at 90°. The hinge itself opens to 180°.')
        resting.keyboard.press('Control+z')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
        resting.keyboard.press('Control+Shift+z')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'], f'picking the door again or undo and redo read the stop out again: {said()}'
        door_card.locator('[data-jf-act=close]').click()
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
        expect(view_note).to_be_empty()
        open_number = door_card.locator('input[type=number][data-jf=open]')
        open_slider = door_card.locator('input[type=range][data-jf=open]')
        open_number.fill('88')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 88')
        resting.evaluate('window.noteSeen = []')
        open_slider.focus()
        open_slider.press('ArrowRight')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 89')
        resting.wait_for_timeout(300)
        assert said() == [], f'a step short of the stop read something out: {said()}'
        open_slider.press('ArrowRight')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
        expect(view_note).to_have_text('Door stopped by Wall at 90°.')
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'], f'stepping onto the stop should read it out once: {said()}'
        open_slider.press('ArrowRight')
        resting.wait_for_timeout(300)
        assert door_open() == 90
        assert said() == ['Door stopped by Wall at 90°.'] * 2, f'a press held back by the stop should read it out once more: {said()}'
        for typed in ['90', '150']:
            door_card.locator('[data-jf-act=close]').click()
            resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
            expect(view_note).to_be_empty()
            resting.evaluate('window.noteSeen = []')
            open_number.fill(typed)
            resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
            resting.wait_for_timeout(300)
            assert said() == ['Door stopped by Wall at 90°.'], f'typing {typed} should read the stop out once: {said()}'
        door_card.locator('[data-jf-act=close]').click()
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
        door_card.locator('summary').click()
        expect(door_card).not_to_have_attribute('open', re.compile('.*'))
        def swing_door(dx, until=lambda: False):
            x, y = picked_spot(resting)
            resting.evaluate('window.noteSeen = []')
            resting.mouse.down()
            for step in range(1, 81):
                resting.mouse.move(x + dx * step / 80, y)
                if until():
                    break
            during = said()
            shown = view_note.text_content()
            resting.mouse.up()
            return during, shown
        opening = -400
        assert swing_door(opening) == ([], ''), 'a drag read the stop out before it ended'
        assert door_open() == 90, f'dragging the door {opening} px did not swing it to the wall: {door_open()}'
        expect(view_note).to_have_text('Door stopped by Wall at 90°.')
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'], said()
        assert swing_door(-opening, until=lambda: door_open() < 90) == ([], ''), 'the stop’s read-out stayed while the door was dragged off it'
        assert 0 < door_open() < 90, door_open()
        resting.keyboard.press('Control+z')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
        resting.wait_for_timeout(300)
        assert said() == [], f'undo back onto the stop read it out: {said()}'
        resting.keyboard.press('Control+z')
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
        expect(view_note).to_be_empty()
        assert swing_door(opening, until=lambda: door_open() > 0) == ([], '')
        assert 0 < door_open() < 90, f'the short drag did not leave the door short of the wall: {door_open()}'
        resting.wait_for_timeout(300)
        assert said() == [], f'a drag that ended short of the stop read something out: {said()}'
        if not door_card.is_visible():
            pick_on(resting, 'Door')
        door_card.locator('summary').click()
        door_card.locator('[data-jf-act=open-full]').click()
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
        expect(view_note).to_have_text('Door stopped by Wall at 90°.')
        door_card.locator('summary').click()
        expect(door_card).not_to_have_attribute('open', re.compile('.*'))
        x, y = picked_spot(resting)
        resting.evaluate('window.noteSeen = []')
        resting.mouse.down()
        for step in range(1, 81):
            resting.mouse.move(x + 400 * step / 80, y)
            if door_open() < 90:
                break
        assert door_open() < 90, 'the drag did not take the door off its stop'
        expect(view_note).to_be_empty()
        for step in range(1, 81):
            resting.mouse.move(x - 400 * step / 80, y)
        assert door_open() == 90, f'the drag did not bring the door back to its stop: {door_open()}'
        resting.mouse.up()
        expect(view_note).to_have_text('Door stopped by Wall at 90°.')
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'], f'a drag off the stop and back onto it should read it out once: {said()}'
        if not door_card.is_visible():
            pick_on(resting, 'Door')
        door_card.locator('summary').click()
        door_card.locator('[data-jf-act=close]').click()
        resting.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
        expect(view_note).to_be_empty()
        resting.evaluate('window.noteSeen = []')
        track = laid_out_box(open_slider)
        resting.mouse.move(track['x'] + 4, track['y'] + track['height'] / 2)
        resting.mouse.down()
        for step in range(1, 41):
            resting.mouse.move(track['x'] + 4 + (track['width'] - 4) * step / 40, track['y'] + track['height'] / 2)
        resting.mouse.up()
        assert door_open() == 90, f'sliding the Open slider past the wall did not stop the door at it: {door_open()}'
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'], f'sliding past the stop with the mouse should read it out once: {said()}'
        open_slider.press('ArrowRight')
        resting.wait_for_timeout(300)
        assert said() == ['Door stopped by Wall at 90°.'] * 2, f'a key press held back after the slide should still read it out: {said()}'
        resting.evaluate('localStorage.clear()')
        resting.close()

        next_frames = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))'
        watch_once = WATCH_NOTE.replace('window.noteSeen = [];', 'window.noteSeen = []; if (note.watched) return; note.watched = true;')
        def held_refusal(page, control, key, note, message):
            control.focus()
            note.evaluate(watch_once)
            page.keyboard.down(key)
            expect(note).to_have_text(message)
            page.evaluate(next_frames)
            page.evaluate('noteSeen.length = 0')
            for _ in range(3):
                page.keyboard.down(key)
                page.evaluate(next_frames)
            page.keyboard.up(key)
            page.wait_for_timeout(100)
            assert page.evaluate('noteSeen') == [], f'{key} held on {control} said "{message}" again on every key repeat: {page.evaluate("noteSeen")}'
            expect(note).to_have_text(message)
            page.keyboard.press(key)
            page.wait_for_function(REREAD)
            expect(note).to_have_text(message)

        held = opened_with('Held keys', [board_at('Side', 400, 200, '+x+y+z'), board_at('Shelf', 400, 200, '+x+y+z', z=18)], [])
        pick_on(held, 'Shelf')
        held.click('#joint-add-open')
        held.select_option('#joint-other', label='Side')
        held.select_option('#joint-kind', 'screws')
        held.click('#joint-add-ok')
        pick_on(held, 'Side')
        held.click('#lock')
        pick_on(held, 'Shelf')
        pinned_by_side = 'Shelf is joined to Side, which is locked. Unlock Side first.'
        for axis in ['y', 'x']:
            expect(held.locator(f'[data-rotate={axis}]')).to_have_attribute('aria-disabled', 'true')
            held_refusal(held, held.locator(f'[data-rotate={axis}]'), 'Enter', held.locator('#editor-note'), pinned_by_side)
        pick_on(held, 'Side')
        row_delete = held.locator('#parts .row-acts button.danger')
        expect(row_delete).to_have_attribute('aria-disabled', 'true')
        held_refusal(held, row_delete, 'Enter', held.locator('#parts-note'), 'Side is locked. Unlock it first to delete it.')
        held.click('#lock')
        held.locator('[data-add-shape=free]:visible').first.click()
        expect(held.locator('#outline-dialog')).to_be_visible()
        expect(held.locator('#outline-undo')).to_have_attribute('aria-disabled', 'true')
        held_refusal(held, held.locator('#outline-undo'), 'Enter', held.locator('#outline-note'), 'Nothing to undo.')
        held.keyboard.press('Escape')
        expect(held.locator('#outline-dialog')).to_be_hidden()
        held.click('#lock')
        expect(held.locator('#edit-outline')).to_have_attribute('aria-disabled', 'true')
        held_refusal(held, held.locator('#edit-outline'), 'Enter', held.locator('#editor-note'), 'Free shape is locked. Unlock it first to change its outline.')
        held.evaluate('localStorage.clear()')
        held.close()

        hung_door = lambda name, extra: opened_with(name, [
            board_at('Side', 1000, 244, '+y+z+x'), board_at('Door', 800, 400, '+y-x+z', z=244), *extra], [])
        wall = board_at('Wall', 82, 100, '+x+y+z', thickness=456, x=-100, z=244)
        def hang(page):
            pick_on(page, 'Door')
            page.click('#joint-add-open')
            page.select_option('#joint-kind', 'hinge')
            page.select_option('#joint-other', label='Side')
            page.click('#joint-add-ok')
            return page.locator('details.joint')

        locked_door = hung_door('Locked door', [wall])
        locked_card = hang(locked_door)
        locked_card.locator('[data-jf-act=open-full]').click()
        locked_door.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
        locked_door.click('#lock')
        if locked_card.get_attribute('open') is None:
            locked_card.locator('summary').click()
        remove_joint = locked_card.locator('[data-jf-act=remove]')
        expect(remove_joint).to_have_attribute('aria-disabled', 'true')
        held_refusal(locked_door, remove_joint, 'Enter', locked_card.locator('.joint-error'), 'That would swing Door, which is locked. Unlock Door first.')
        locked_door.evaluate('localStorage.clear()')
        locked_door.close()

        sizes = stock_page(1280)
        sizes_group = sizes.locator('section.stock-group')
        for _ in range(3):
            sizes_group.locator('.stock-add').click()
        expect(sizes_group.locator('.stock-row')).to_have_count(4)
        held_refusal(sizes, sizes_group.locator('.stock-add'), 'Enter', sizes_group.locator('.stock-note'), 'A wood can have 4 stock sizes at most. Remove one first.')
        sizes.close()

        repeating = hung_door('Held at the stop', [wall])
        repeating_card = hang(repeating)
        stop_said = 'Door stopped by Wall at 90°.'
        repeating_note = repeating.locator('#view-note')
        heard = lambda: repeating.evaluate('noteSeen.filter(Boolean)')
        def hold_at_stop(control, key, events):
            control.focus()
            repeating_note.evaluate(watch_once)
            for _ in range(events):
                repeating.keyboard.down(key)
                repeating.evaluate(next_frames)
            repeating.keyboard.up(key)
            repeating.wait_for_timeout(300)
        door_angle = lambda: repeating.evaluate('woodworkingPlanner.project.joints[0].open')
        repeating_number = repeating_card.locator('input[type=number][data-jf=open]')
        repeating_slider = repeating_card.locator('input[type=range][data-jf=open]')
        repeating_number.fill('88')
        repeating.wait_for_function('woodworkingPlanner.project.joints[0].open === 88')
        hold_at_stop(repeating_slider, 'ArrowRight', 8)
        assert door_angle() == 90, door_angle()
        assert heard() == [stop_said], f'ArrowRight held against the stop read it out more than once: {heard()}'
        repeating_slider.press('ArrowRight')
        repeating.wait_for_timeout(300)
        assert heard() == [stop_said] * 2, f'a fresh press held back by the stop should read it once more: {heard()}'
        repeating_card.locator('[data-jf-act=close]').click()
        repeating.wait_for_function('woodworkingPlanner.project.joints[0].open === 0')
        hold_at_stop(repeating_card.locator('[data-jf-act=open-full]'), 'Enter', 6)
        assert door_angle() == 90, door_angle()
        assert heard() == [stop_said], f'Enter held on Open fully read the stop out more than once: {heard()}'
        repeating_number.fill('88')
        repeating.wait_for_function('woodworkingPlanner.project.joints[0].open === 88')
        hold_at_stop(repeating_number, 'ArrowUp', 6)
        assert door_angle() == 90, door_angle()
        assert heard() == [stop_said], f'ArrowUp held in the Open field read the stop out more than once: {heard()}'
        repeating.evaluate('localStorage.clear()')
        repeating.close()

        arriving = hung_door('Stop comes to the door', [wall])
        arriving_card = hang(arriving)
        arriving_note = arriving.locator('#view-note')
        arriving_note.evaluate(WATCH_NOTE)
        told = lambda: arriving.evaluate('noteSeen.filter(Boolean)')
        arriving_card.locator('[data-jf-act=open-full]').click()
        expect(arriving_note).to_have_text(stop_said)
        arriving.wait_for_timeout(300)
        assert told() == [stop_said], told()
        stops_tick = arriving_card.locator('[data-jf=stops]')
        stops_tick.uncheck()
        expect(arriving_note).to_be_empty()
        arriving.evaluate('noteSeen.length = 0')
        stops_tick.check()
        expect(arriving_note).to_have_text(stop_said)
        arriving.wait_for_timeout(300)
        assert told() == [stop_said], f'ticking Stops brought the door onto the wall and should read it out once: {told()}'
        expect(arriving.locator('#view-sel')).to_have_text('Door · open 90° · stopped by Wall')
        stops_tick.uncheck()
        expect(arriving_note).to_be_empty()
        arriving.evaluate('noteSeen.length = 0')
        arriving.keyboard.press('Control+z')
        arriving.wait_for_function('woodworkingPlanner.project.joints[0].stops !== false')
        arriving.wait_for_timeout(300)
        assert told() == [], f'undo back onto the stop read it out: {told()}'
        edge = arriving_card.locator('[data-jf=edge]')
        edge.select_option(label='Right edge')
        arriving_card.locator('input[type=number][data-jf=open]').fill('90')
        arriving.wait_for_function('woodworkingPlanner.project.joints[0].open === 90')
        arriving.wait_for_timeout(300)
        assert told() == [], f'a hinge edge with no stop read something out: {told()}'
        expect(arriving.locator('#view-sel')).to_have_text('Door · open 90°')
        edge.select_option(label='Left edge')
        expect(arriving_note).to_have_text(stop_said)
        arriving.wait_for_timeout(300)
        assert told() == [stop_said], f'a hinge edge that brings a stop to the door should read it out once: {told()}'
        pick_on(arriving, 'Wall')
        arriving.evaluate('noteSeen.length = 0')
        arriving.fill('#editor [name=name]', 'Brick wall')
        pick_on(arriving, 'Door')
        arriving.wait_for_timeout(300)
        assert told() == [], f'renaming the wall the door rests on read something out: {told()}'
        expect(arriving.locator('#view-sel')).to_have_text('Door · open 90° · stopped by Brick wall')
        arriving.evaluate('localStorage.clear()')
        arriving.close()

        block = board_at('Block', 100, 100, '+x+y+z', thickness=100, x=100, z=500)
        blocked_door = hung_door('Block in the way', [block])
        blocked_card = hang(blocked_door)
        expect(blocked_card.locator('input[type=number][data-jf=open]')).to_have_value('0')
        blocked_note = blocked_door.locator('#view-note')
        pick_on(blocked_door, 'Side')
        blocked_note.evaluate(WATCH_NOTE)
        blocked_door.fill('#editor [name=z]', '238')
        expect(blocked_note).to_have_text('Door can’t open: Block is in the way.')
        blocked_door.wait_for_timeout(300)
        assert blocked_door.evaluate('noteSeen.filter(Boolean)') == ['Door can’t open: Block is in the way.'], blocked_door.evaluate('noteSeen')
        blocked_door.evaluate('localStorage.clear()')
        blocked_door.close()

        moved_in = hung_door('Block moved in', [block])
        hang(moved_in)
        moved_note = moved_in.locator('#view-note')
        pick_on(moved_in, 'Block')
        moved_note.evaluate(WATCH_NOTE)
        moved_in.fill('#editor [name=z]', '262')
        moved_in.wait_for_function('woodworkingPlanner.project.parts[2].z === 262')
        moved_in.wait_for_timeout(300)
        assert moved_in.evaluate('noteSeen.filter(Boolean)') == [], f'a piece moved into a door’s way while picked read something out: {moved_in.evaluate("noteSeen")}'
        pick_on(moved_in, 'Door')
        expect(moved_in.locator('#view-sel')).to_have_text('Door · closed · stopped by Block')
        moved_in.wait_for_timeout(300)
        assert moved_in.evaluate('noteSeen.filter(Boolean)') == [], f'picking a door at rest read its stop out: {moved_in.evaluate("noteSeen")}'
        moved_in.evaluate('localStorage.clear()')
        moved_in.close()

        def held_into(page, key, note, message):
            note.evaluate(watch_once)
            page.evaluate('noteSeen.length = 0')
            for _ in range(6):
                page.keyboard.down(key)
                page.evaluate(next_frames)
            page.keyboard.up(key)
            page.wait_for_timeout(200)
            assert page.evaluate('noteSeen.filter(Boolean)') == [message], f'{key} held into "{message}", said once before, should say it once: {page.evaluate("noteSeen")}'
            expect(note).to_have_text(message)

        past_limit = 'That would move Edge past ±10000 mm.'
        limit = opened_with('Held into the limit again', [board_at('Edge', 400, 200, '+x+y+z', x=9960)], [])
        pick_on(limit, 'Edge')
        limit_note = limit.locator('#parts-note')
        for _ in range(5):
            limit.keyboard.press('ArrowRight')
        expect(limit_note).to_have_text(past_limit)
        for _ in range(3):
            limit.keyboard.press('ArrowLeft')
        limit.wait_for_function('woodworkingPlanner.project.parts[0].x === 9970')
        expect(limit_note).to_be_empty()
        held_into(limit, 'ArrowRight', limit_note, past_limit)
        limit.evaluate('localStorage.clear()')
        limit.close()

        undoing = opened_with('Held into Nothing to undo again', [board_at('Side', 400, 200, '+x+y+z')], [])
        undoing.locator('[data-add-shape=free]:visible').first.click()
        expect(undoing.locator('#outline-dialog')).to_be_visible()
        outline_note = undoing.locator('#outline-note')
        outline_undo = undoing.locator('#outline-undo')
        outline_undo.focus()
        undoing.keyboard.press('Enter')
        expect(outline_note).to_have_text('Nothing to undo.')
        undoing.locator('#outline-svg').focus()
        undoing.keyboard.press('PageDown')
        undoing.click('#outline-add')
        undoing.click('#outline-add')
        expect(outline_note).not_to_have_text('Nothing to undo.')
        outline_undo.focus()
        held_into(undoing, 'Enter', outline_note, 'Nothing to undo.')
        undoing.keyboard.press('Escape')
        undoing.evaluate('localStorage.clear()')
        undoing.close()

        clicked = opened_with('Clicked while a key is held', [board_at('Side', 400, 200, '+x+y+z', locked=True)], [])
        pick_on(clicked, 'Side')
        clicked_note = clicked.locator('#editor-note')
        clicked_heard = lambda: clicked.evaluate('noteSeen.filter(Boolean)')
        turn_locked = 'Side is locked. Unlock it first to turn it.'
        clicked_turn = clicked.locator('[data-rotate=y]')
        clicked_note.evaluate(WATCH_NOTE)
        clicked.keyboard.down('Shift')
        clicked.keyboard.down('Shift')
        for count in [1, 2]:
            clicked_turn.click(force=True)
            clicked.wait_for_timeout(200)
            assert clicked_heard() == [turn_locked] * count, f'click {count} on a refusing Turn with Shift held: {clicked_heard()}'
        clicked.keyboard.up('Shift')
        clicked_row = clicked.locator('#parts .row-main').first
        clicked_parts_note = clicked.locator('#parts-note')
        delete_locked = 'Side is locked. Unlock it first to delete it.'
        clicked_row.focus()
        clicked_parts_note.evaluate(WATCH_NOTE)
        clicked.keyboard.down('Delete')
        clicked.keyboard.down('Delete')
        expect(clicked_parts_note).to_have_text(delete_locked)
        clicked.wait_for_timeout(200)
        clicked.locator('#parts .row-acts button.danger').click(force=True)
        clicked.wait_for_timeout(200)
        clicked.keyboard.up('Delete')
        assert clicked_heard() == [delete_locked] * 2, f'a click on Delete while the Delete key is held should say it again: {clicked_heard()}'
        clicked.evaluate('localStorage.clear()')
        clicked.close()

        cant_open = 'Door can’t open: Block is in the way.'
        typed_frame = hung_door('Frame position typed', [block])
        hang(typed_frame)
        pick_on(typed_frame, 'Side')
        typed_note = typed_frame.locator('#view-note')
        typed_note.evaluate(WATCH_NOTE)
        typed_heard = lambda: typed_frame.evaluate('noteSeen.filter(Boolean)')
        frame_z = typed_frame.locator('#editor [name=z]')
        frame_z.click()
        frame_z.press('Control+a')
        frame_z.press_sequentially('2385', delay=60)
        typed_frame.wait_for_function('woodworkingPlanner.project.parts[0].z === 2385')
        typed_frame.wait_for_timeout(1800)
        assert typed_heard() == [], f'typing 2385 read out a stop the door met only at 238: {typed_heard()}'
        frame_z.press('Control+a')
        frame_z.press_sequentially('238', delay=60)
        expect(typed_note).to_have_text(cant_open)
        typed_frame.wait_for_timeout(1800)
        assert typed_heard() == [cant_open], f'typing 238 should read the stop once: {typed_heard()}'
        frame_z.press('Control+a')
        frame_z.press_sequentially('2385', delay=60)
        typed_frame.wait_for_function('woodworkingPlanner.project.parts[0].z === 2385')
        frame_z.press('Tab')
        typed_frame.wait_for_timeout(300)
        typed_frame.evaluate('noteSeen.length = 0')
        frame_z.click()
        frame_z.press('Control+a')
        frame_z.press_sequentially('238', delay=60)
        frame_z.press('Tab')
        typed_frame.wait_for_function('noteSeen.filter(Boolean).length', timeout=900)
        assert typed_heard() == [cant_open], f'leaving the field should read the stop at once: {typed_heard()}'
        typed_frame.evaluate('localStorage.clear()')
        typed_frame.close()

        flapped = opened_with('Door and flap', [
            board_at('Side', 1000, 244, '+y+z+x'), board_at('Door', 800, 400, '+y-x+z', z=244), board_at('Flap', 200, 400, '+y-x+z', y=800, z=244)], [])
        for piece_name, frame_name in [('Door', 'Side'), ('Flap', 'Door')]:
            pick_on(flapped, piece_name)
            flapped.click('#joint-add-open')
            flapped.select_option('#joint-kind', 'hinge')
            flapped.select_option('#joint-other', label=frame_name)
            flapped.click('#joint-add-ok')
        pick_on(flapped, 'Door')
        door_hinge = flapped.evaluate('(() => { const { parts, joints } = woodworkingPlanner.project; const door = parts.find((p) => p.name === "Door").id; return joints.find((j) => j.part === door).id; })()')
        flap_hinge = flapped.evaluate('(() => { const { parts, joints } = woodworkingPlanner.project; const flap = parts.find((p) => p.name === "Flap").id; return joints.find((j) => j.part === flap).id; })()')
        flap_card = flapped.locator(f'[data-joint-card="{flap_hinge}"]')
        expect(flap_card.locator('.jn')).to_have_text('Hinge · carries Flap')
        flap_card.evaluate('(card) => { window.flapWrites = 0; new MutationObserver((seen) => (flapWrites += seen.length)).observe(card, { childList: true, characterData: true, attributes: true, subtree: true }); }')
        door_angle = lambda: flapped.evaluate(f'woodworkingPlanner.project.joints.find((j) => j.id === "{door_hinge}").open')
        x, y = picked_spot(flapped)
        flapped.mouse.down()
        for dx in [400, -400]:
            for step in range(1, 81):
                flapped.mouse.move(x + dx * step / 80, y)
                if door_angle():
                    break
            if door_angle():
                break
        swung = door_angle()
        assert swung, 'dragging the door either way did not swing it'
        expect(flapped.locator(f'[data-joint-card="{door_hinge}"] summary .dim')).to_contain_text(f'open {swung}°')
        assert flapped.evaluate('flapWrites') == 0, f'the flap’s card was rewritten {flapped.evaluate("flapWrites")} times while the door was dragged'
        flapped.mouse.up()
        flap_text = lambda: flap_card.evaluate('(card) => [...card.querySelectorAll("summary, .joint-body > .warn, .stop-note")].map((n) => n.textContent)')
        after_drag = flap_text()
        pick_on(flapped, 'Side')
        pick_on(flapped, 'Door')
        assert flap_text() == after_drag, f'after the drag the flap’s card read {after_drag}, not its current {flap_text()}'
        flapped.evaluate('localStorage.clear()')
        flapped.close()

        lying = '+x-z+y'
        overhung = opened_with('Overhung plates', [
            board_at('Board', 600, 200, lying), {'name': 'Disc', 'shape': 'disc', 'diameter': 300, 'thickness': 18, 'pose': lying, 'x': 600, 'z': 50},
            board_at('Long board', 600, 200, lying, x=2000), {'name': 'Tri', 'shape': 'triangle', 'length': 300, 'width': 200, 'thickness': 18, 'pose': lying, 'x': 2600}], [
            plate_on('cornerPlate', 1, 0, leg=80, width=16, face='-y'), plate_on('mendingPlate', 3, 2, count=1, length=300, width=16, face='-y')])
        hung = lambda name: overhung.locator('#parts li').filter(has=overhung.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.warn')
        for name in ['Board', 'Disc']:
            expect(hung(name)).to_have_text('Joint doesn’t suit how the pieces meet')
        for name in ['Long board', 'Tri']:
            expect(hung(name)).to_have_text('Plate hangs over an edge')
        pick_on(overhung, 'Disc')
        overhung.locator('details.joint summary').click()
        expect(overhung.locator('details.joint .joint-body > .warn')).to_have_text('A corner plate has to lie flat on both pieces, and here it would hang over the edge of Disc. Use screws instead.')
        expect(overhung.locator('details.joint [data-jf=face]')).to_have_attribute('aria-disabled', 'true')
        pick_on(overhung, 'Tri')
        overhung.locator('details.joint summary').click()
        expect(overhung.locator('details.joint .joint-body > .warn')).to_have_text('The plate (300 × 16) hangs over the edge of Tri. Use a smaller plate.')
        overhung.evaluate('localStorage.clear()')
        overhung.close()

        stack = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        stack.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        stack.on('pageerror', lambda e: errors.append(str(e)))
        stack.goto(URL)
        stack.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        stack.click('#new-project')
        for _ in range(3):
            stack.click('#add')
        expect(stack.locator('#parts li')).to_have_count(3)
        expect(stack.locator('#parts li').first.locator('.dim')).to_have_text('24 × 8 × 3/4')
        expect(stack.locator('#editor [name=x]')).to_have_value('52')
        for index, floor in [(1, '3/4'), (2, '1 1/2')]:
            stack.locator('#parts li').nth(index).locator('.row-main').click()
            stack.fill('#editor [name=x]', '0')
            stack.fill('#editor [name=y]', floor)
        assert stack.evaluate('woodworkingPlanner.project.parts.map((p) => p.y)') == [0, 19.05, 38.1]
        expect(stack.locator('#parts .warn')).to_have_count(0)
        expect(stack.locator('#joint-add-open')).to_be_visible()
        thickness = stack.locator('#editor [name=thickness]')
        thickness.fill('400')
        expect(stack.locator('#thickness-error')).to_have_text('Enter a size above 0, up to 393 11/16 in.')
        length = stack.locator('#editor [name=length]')
        length.fill('')
        length.press_sequentially('3 1')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        length.press_sequentially('/')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        length.press_sequentially('2')
        assert stack.evaluate('woodworkingPlanner.project.parts[2].length') == 88.9
        stack.keyboard.press('Tab')
        expect(length).to_have_value('3 1/2')
        length.focus()
        stack.keyboard.press('ArrowUp')
        expect(length).to_have_value('3 9/16')
        assert stack.evaluate('woodworkingPlanner.project.parts[2].length') == 90.4875
        length.fill('89mm')
        assert stack.evaluate('woodworkingPlanner.project.parts[2].length') == 89
        stack.keyboard.press('Tab')
        expect(length).to_have_value('3 1/2')
        length.fill('3 1/0')
        expect(stack.locator('#length-error')).to_have_text('That fraction divides by 0. Enter one such as 1/2.')
        length.fill('abc')
        expect(stack.locator('#length-error')).to_have_text('Enter a length such as 3 1/2, 3.5, 6\' 3" or 89mm.')
        expect(length).to_have_attribute('aria-invalid', 'true')
        stack.keyboard.press('Tab')
        expect(length).to_have_value('abc')
        stack.close()

        shoulders = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        shoulders.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        shoulders.on('pageerror', lambda e: errors.append(str(e)))
        shoulders.goto(URL)
        shoulders.evaluate('localStorage.setItem("woodworking-planner:project", %s)' % json.dumps(json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Shoulders', 'joints': [], 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10},
            {'name': 'Offset rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 300, 'z': 30}]})))
        shoulders.reload()
        shoulders.locator('#parts li').first.locator('.row-main').click()
        for other in ['Rail', 'Offset rail']:
            shoulders.click('#joint-add-open')
            shoulders.select_option('#joint-kind', 'tenon')
            shoulders.select_option('#joint-other', label=other)
            shoulders.click('#joint-add-ok')
        help_of = lambda other: shoulders.locator('details.joint', has_text=f'takes {other}').locator('[data-live]')
        for unit, centred, offset in [
                ('mm', 'Shoulders: 8 on each face, 10 on each edge. Rail is cut 30 longer at this end.',
                 'Shoulders: 4.5 and 13.5 on the faces, 10 on each edge. Offset rail is cut 30 longer at this end.'),
                ('in16', 'Shoulders: 5/16 on each face, 3/8 on each edge. Rail is cut 1 3/16 longer at this end.',
                 'Shoulders: 3/16 and 9/16 on the faces, 3/8 on each edge. Offset rail is cut 1 3/16 longer at this end.')]:
            shoulders.get_by_role('combobox', name='Units', exact=True).select_option(unit)
            expect(help_of('Rail')).to_have_text(centred)
            expect(help_of('Offset rail')).to_have_text(offset)
        shoulders.close()

        names = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        names.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        names.on('pageerror', lambda e: errors.append(str(e)))
        names.goto(URL)
        names_load = lambda parts, joints: (names.evaluate('localStorage.setItem("woodworking-planner:project", %s)' % json.dumps(json.dumps(
            {'format': 'woodworking-planner', 'version': 4, 'name': 'Names', 'parts': parts, 'joints': joints}))), names.reload())
        names_item = lambda name: names.locator('#parts li').filter(has=names.locator('.nm', has_text=re.compile(f'^{re.escape(name)}$')))
        screws = {'kind': 'screws', 'count': 2, 'diameter': 4, 'length': 30, 'glued': False}
        names_load([{'name': 'Side no. 2', 'length': 1000, 'width': 244, 'thickness': 18, 'pose': '+y+z+x'},
                    {'name': 'Shelf', 'length': 764, 'width': 244, 'thickness': 18, 'pose': '+x-z+y', 'x': 40, 'y': 300}],
                   [{**screws, 'part': 1, 'to': 0}])
        names_item('Shelf').locator('.row-main').click()
        names_card = names.locator('details.joint')
        expect(names_card.locator('summary .warn')).to_have_text('Shelf no longer touches Side no. 2')
        names_card.locator('summary').click()
        expect(names_card.locator('.joint-body > .warn')).to_have_text('Shelf no longer touches Side no. 2. Move them back together, or remove the joint.')
        names_load([{'name': 'Side', 'length': 1000, 'width': 244, 'thickness': 18, 'pose': '+y+z+x'},
                    {'name': 'Shelf', 'length': 764, 'width': 244, 'thickness': 18, 'pose': '+x-z+y', 'x': 18, 'y': 300},
                    {'name': 'thick; door', 'length': 1000, 'width': 400, 'thickness': 18, 'pose': '+y-x+z', 'z': 244}],
                   [{**screws, 'part': 1, 'to': 0}, {**screws, 'part': 2, 'to': 1},
                    {'kind': 'hinge', 'part': 2, 'to': 0, 'hingeType': 'butt', 'count': 2, 'size': 75, 'screwsEach': 6, 'screwDiameter': 3.5,
                     'screwLength': 16, 'opensTo': 180, 'open': 0, 'edge': '-x', 'stops': True}])
        expect(names_item('thick; door').locator('.warn')).to_contain_text('Hinge can’t swing')
        expect(names_item('thick; door').locator('.warn')).not_to_contain_text('Too thin')
        names_item('thick; door').locator('.row-main').click()
        expect(names.locator('details.joint', has_text='Hinge').locator('summary .warn')).to_have_text('Can’t swing: thick; door is also fixed to Side through Shelf')
        names.close()

        reset = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        reset.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        reset.on('pageerror', lambda e: errors.append(str(e)))
        reset.goto(URL)
        reset.evaluate('localStorage.setItem("woodworking-planner:project", %s)' % json.dumps(json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Reset', 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10}],
            'joints': [{'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True}]})))
        reset.reload()
        reset.locator('#parts li').first.locator('.row-main').click()
        reset_card = reset.locator('details.joint')
        reset_card.locator('summary').click()
        suggest = reset_card.locator('[data-jf-act=suggest]')
        expect(suggest).to_be_hidden()
        reset_length = reset_card.locator('[data-jf=length]')
        reset_length.fill('20000')
        expect(reset_card.locator('.joint-error')).to_have_text('Enter a length up to 45, the depth of Leg there, or tick Through tenon.')
        expect(suggest).to_be_visible()
        reset_length.blur()
        expect(reset_length).to_have_value('20000')
        expect(reset_length).to_have_attribute('aria-invalid', 'true')
        suggest.click()
        expect(reset_length).to_have_value('30')
        expect(reset_length).not_to_have_attribute('aria-invalid', 'true')
        expect(reset_card.locator('.joint-error')).to_be_empty()
        expect(reset_card.locator('.joint-said')).to_have_text('Set to the suggested sizes.')
        expect(suggest).to_be_hidden()
        assert reset.evaluate('document.activeElement.matches("details.joint[open] summary")'), \
            f'Use suggested sizes dropped focus to {reset.evaluate("document.activeElement.tagName")}'
        expect(reset.locator('#undo')).to_be_disabled()
        reset_card.locator('[data-jf=width]').fill('30')
        expect(reset_card.locator('.joint-said')).to_be_empty()
        expect(suggest).to_be_visible()
        suggest.click()
        expect(reset_card.locator('[data-jf=width]')).to_have_value('60')
        expect(reset_card.locator('.joint-said')).to_have_text('Set to the suggested sizes.')
        reset.click('#undo')
        assert reset.evaluate('woodworkingPlanner.project.joints[0].width') == 30, 'Use suggested sizes took more than one undo step'
        expect(reset_card.locator('[data-jf=width]')).to_have_value('30')
        expect(reset_card.locator('.joint-said')).to_be_empty()
        reset.click('#redo')
        expect(reset_card.locator('[data-jf=width]')).to_have_value('60')
        expect(reset_card.locator('.joint-said')).to_be_empty()
        reset.close()

        screwed = lambda part, to, length=30: {'kind': 'screws', 'part': part, 'to': to, 'count': 2, 'diameter': 4, 'length': length, 'glued': False}
        no_sideways = lambda page, selector: page.evaluate(f'(() => {{ const n = document.querySelector({json.dumps(selector)}); return n.scrollWidth <= n.clientWidth; }})()')
        def at_width(page, width):
            page.set_viewport_size({'width': width, 'height': 900 if width > 720 else 800})
            if width < 720:
                page.click('.tabs [data-tab=parts]')
        CARD_BUTTONS = '''(card) => [...card.querySelectorAll('.joint-body .duo button')].filter((button) => button.offsetParent).map((button) => {
            const box = button.getBoundingClientRect(), range = document.createRange();
            range.selectNodeContents(button);
            const text = range.getBoundingClientRect();
            return { text: button.textContent, height: box.height, lines: Math.round(text.height / parseFloat(getComputedStyle(button).lineHeight)),
                above: text.top - box.top, below: box.bottom - text.bottom };
        })'''
        def open_card_on(page, name, width):
            at_width(page, width)
            pick_on(page, name)
            if width < 720:
                page.click('.tabs [data-tab=edit]')
            card = page.locator('details.joint').first
            if card.get_attribute('open') is None:
                card.locator('summary').click()
            return card

        warned_card = opened_with('Warned card', [board_at('Short rail', 30, 60, '+x+y+z'), board_at('Next rail', 400, 60, '+x+y+z', x=30)], [
            plate_on('mendingPlate', 1, 0, count=1, length=63, width=12)])
        for width in [1280, 360, 320]:
            card = open_card_on(warned_card, 'Next rail', width)
            expect(card.locator('.joint-body > .warn')).to_have_text('The plate (63 × 12) is longer than the pieces leave room for (60).')
            laid = card.evaluate('''(card) => {
                const body = card.querySelector('.joint-body'), warn = body.querySelector(':scope > .warn');
                const row = [...body.children].find((child) => child.querySelector('input[type=number]'));
                return { columns: getComputedStyle(body).gridTemplateColumns, warn: warn.getBoundingClientRect().width, row: row.getBoundingClientRect().width };
            }''')
            assert len(laid['columns'].split()) == 1 and abs(laid['warn'] - laid['row']) < 0.5, f'a card with a warning is not one column at {width}: {laid}'
            assert warned_card.evaluate('document.documentElement.scrollWidth') <= width, f'a card with a warning scrolls the page sideways at {width}'
            if width == 1280:
                assert no_sideways(warned_card, '.inspector'), 'a card with a warning scrolls the edit panel sideways'
            wrapped = [action for action in card.evaluate(CARD_BUTTONS) if action['lines'] > 1]
            assert wrapped or width != 1280, 'no card action wraps at 1280'
            for action in wrapped:
                assert action['above'] >= 4 and action['below'] >= 4, f'a wrapped card action touches its border at {width}: {action}'
        warned_card.evaluate('localStorage.clear()')
        warned_card.close()

        overlapped = opened_with('Overlapped', [board_at('Shelf', 3000, 60, '+x+y+z'), board_at('Side', 400, 60, '+x+y+z', x=390)], [screwed(1, 0)])
        for width in [1280, 360, 320]:
            at_width(overlapped, width)
            row_warning = overlapped.locator('#parts li').filter(has=overlapped.locator('.nm', has_text=re.compile('^Side$'))).locator('.warn')
            expect(row_warning).to_have_text('Overlaps another piece · Joint no longer touches')
            assert row_warning.evaluate('(n) => n.scrollWidth <= n.clientWidth'), f'a row’s warning is cut off at {width}'
            assert no_sideways(overlapped, '#parts'), f'a row’s warning scrolls the parts list sideways at {width}'
            assert overlapped.evaluate('document.documentElement.scrollWidth') <= width, f'a row’s warning scrolls the page sideways at {width}'
        overlapped.evaluate('localStorage.clear()')
        overlapped.close()

        long_name = 'Shelfboard' * 7
        unspaced = opened_with('Unspaced', [board_at(long_name, 400, 60, '+x+y+z'), board_at('Rail', 400, 60, '+x+y+z', x=900)], [screwed(1, 0)])
        for width in [1280, 360, 320]:
            at_width(unspaced, width)
            expect(unspaced.locator('#parts .tag', has_text=long_name)).to_have_count(1)
            assert unspaced.evaluate('document.documentElement.scrollWidth') <= width, f'a name with no space scrolls the Parts tab sideways at {width}'
            assert no_sideways(unspaced, '#parts'), f'a name with no space scrolls the parts list sideways at {width}'
            card = open_card_on(unspaced, 'Rail', width)
            expect(card.locator('summary .jn')).to_contain_text(long_name)
            expect(card.locator('.joint-body > .warn')).to_contain_text(long_name)
            assert unspaced.evaluate('document.documentElement.scrollWidth') <= width, f'a name with no space scrolls the Edit tab sideways at {width}'
            if width == 1280:
                assert no_sideways(unspaced, '.inspector'), 'a name with no space scrolls the edit panel sideways'
        unspaced.evaluate('localStorage.clear()')
        unspaced.close()

        stacked = opened_with('Stacked', [board_at('Bottom', 400, 200, '+x-z+y'), board_at('Top', 400, 200, '+x-z+y', y=18)], [screwed(1, 0)])
        pick_on(stacked, 'Top')
        stacked_card = stacked.locator('details.joint')
        stacked_card.locator('summary').click()
        quiet = stacked_card.locator('.joint-body > .warn')
        expect(quiet).to_be_empty()
        rendered = quiet.evaluate('''(warn) => {
            const box = warn.getBoundingClientRect(), body = warn.parentElement;
            const row = [...body.children].find((child) => child.querySelector('input[type=number]'));
            const gap = row.getBoundingClientRect().top - body.getBoundingClientRect().top - parseFloat(getComputedStyle(body).paddingTop);
            return { hidden: warn.hasAttribute('hidden'), display: getComputedStyle(warn).display, width: box.width, height: box.height, gap };
        }''')
        assert not rendered['hidden'] and rendered['display'] != 'none', f'an empty card warning is taken out of the page: {rendered}'
        assert rendered['width'] <= 1 and rendered['height'] <= 1 and abs(rendered['gap']) < 0.5, f'an empty card warning takes room: {rendered}'
        cdp = stacked.context.new_cdp_session(stacked)
        root = cdp.send('DOM.getDocument', {'depth': 0})['root']['nodeId']
        warn_node = cdp.send('DOM.querySelector', {'nodeId': root, 'selector': 'details.joint .joint-body > .warn'})['nodeId']
        exposed = cdp.send('Accessibility.getPartialAXTree', {'nodeId': warn_node, 'fetchRelatives': False})['nodes'][0]
        assert not exposed.get('ignored') and exposed['role']['value'] == 'status', f'an empty card warning is not in the accessibility tree: {exposed}'
        cdp.detach()
        quiet.evaluate('''(warn) => {
            window.warnSeen = [];
            new MutationObserver((records) => records.forEach((record) => warnSeen.push({ type: record.type, attribute: record.attributeName, text: warn.textContent,
                rendered: !warn.hidden && getComputedStyle(warn).display !== 'none' }))).observe(warn, { childList: true, characterData: true, subtree: true, attributes: true });
        }''')
        stacked_card.locator('[data-jf=length]').fill('50')
        expect(quiet).to_have_text('Longer than both pieces together (36 mm): it will come out the other side.')
        stacked.wait_for_timeout(300)
        warn_seen = stacked.evaluate('warnSeen')
        texts = [record for record in warn_seen if record['type'] != 'attributes']
        assert len(texts) == 1 and texts[0]['rendered'], f'the card warning should change once, already in the page: {warn_seen}'
        assert not any(record['attribute'] == 'hidden' for record in warn_seen), f'the card warning was hidden or shown: {warn_seen}'
        stacked_count = stacked_card.locator('[data-jf=count]')
        stacked_count.fill('0')
        expect(stacked_card.locator('.joint-error')).to_have_text(re.compile('^Enter a whole number from'))
        stacked_card.locator('.joint-error').evaluate('(n) => { window.errorSeen = 0; new MutationObserver((records) => (errorSeen += records.length)).observe(n, { childList: true, characterData: true, subtree: true }); }')
        stacked_count.fill('-1')
        expect(stacked_count).to_have_attribute('aria-invalid', 'true')
        stacked.wait_for_timeout(300)
        assert stacked.evaluate('errorSeen') == 0, 'a joint error was rewritten with the text it already had'
        stacked_count.fill('2')
        expect(stacked_card.locator('.joint-error')).to_be_empty()

        save_state = stacked.locator('#save-state')
        expect(save_state).to_have_text('Saved in this browser')
        save_state.evaluate('(n) => { window.savedSeen = 0; new MutationObserver((records) => (savedSeen += records.length)).observe(n, { childList: true, characterData: true, subtree: true, attributes: true }); }')
        stacked.fill('#editor [name=name]', 'Top board')
        stacked.fill('#editor [name=name]', 'Top')
        stacked.wait_for_function('woodworkingPlanner.project.parts[1].name === "Top"')
        stacked.wait_for_timeout(300)
        assert stacked.evaluate('savedSeen') == 0, 'the save state was rewritten with the text it already had'

        all_joined = 'Every piece it touches is already joined to it.'
        stacked.locator('#joint-add').evaluate('''(panel) => {
            const note = panel.querySelector('#joint-add-note');
            window.addSeen = [];
            new MutationObserver(() => addSeen.push([panel.hidden, note.textContent]))
                .observe(panel, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
        }''')
        for opening in ['first', 'again']:
            stacked.evaluate('window.addSeen = []')
            stacked.click('#joint-add-open')
            expect(stacked.locator('#joint-add-note')).to_have_text(all_joined)
            stacked.wait_for_timeout(300)
            shown = [text for hidden, text in stacked.evaluate('addSeen') if not hidden]
            assert shown and shown[0] == '' and shown[-1] == all_joined, f'Add joint… opened {opening} with its note already written: {shown}'
            stacked.evaluate('window.addSeen = []')
            stacked.select_option('#joint-kind', 'nails')
            stacked.wait_for_timeout(300)
            assert '' not in [text for hidden, text in stacked.evaluate('addSeen')], 'the Add joint note was said again with the same text'
            stacked.click('#joint-add-cancel')
        stacked.evaluate('localStorage.clear()')
        stacked.close()

        concealed_text = 'Concealed hinges need a door at least 16 mm thick; Door is 12 mm.'
        thin = opened_with('Thin door', [board_at('Side', 1000, 244, '+y+z+x'), board_at('Door', 800, 400, '+y-x+z', thickness=12, z=244)], [])
        pick_on(thin, 'Door')
        thin.click('#joint-add-open')
        thin.select_option('#joint-kind', 'hinge')
        thin.select_option('#joint-other', label='Side')
        thin.click('#joint-add-ok')
        thin_card = thin.locator('details.joint')
        expect(thin_card).to_have_attribute('open', '')
        thin.locator('#joints').evaluate('''(list) => {
            window.noteSeen = [];
            new MutationObserver(() => noteSeen.push(list.querySelector('.joint-body > .warn')?.textContent))
                .observe(list, { childList: true, characterData: true, subtree: true });
        }''')
        thin_card.locator('[data-jf=hingeType]').select_option('concealed')
        expect(thin_card.locator('.joint-body > .warn')).to_have_text(concealed_text)
        thin.wait_for_function(REREAD)
        pick_on(thin, 'Side')
        expect(thin_card.locator('.joint-body > .warn')).to_have_text(concealed_text)
        thin.evaluate('window.noteSeen = []')
        pick_on(thin, 'Door')
        expect(thin_card.locator('.joint-body > .warn')).to_have_text(concealed_text)
        thin.wait_for_timeout(300)
        picked_seen = thin.evaluate('noteSeen')
        assert picked_seen and set(picked_seen) == {concealed_text}, f'picking the door again read its card warning out: {picked_seen}'
        thin_card.locator('[data-jf=hingeType]').select_option('butt')
        expect(thin_card.locator('.joint-body > .warn')).to_be_empty()
        thin.keyboard.press('Escape')
        expect(thin.locator('#editor')).to_be_hidden()
        thin.keyboard.press('Control+z')
        thin.wait_for_function('woodworkingPlanner.project.joints[0].hingeType === "concealed"')
        thin.evaluate('window.noteSeen = []')
        pick_on(thin, 'Door')
        expect(thin_card.locator('.joint-body > .warn')).to_have_text(concealed_text)
        thin.wait_for_timeout(300)
        undone_seen = thin.evaluate('noteSeen')
        assert undone_seen and set(undone_seen) == {concealed_text}, f'picking the door after Escape and an undo read its card warning out: {undone_seen}'
        thin.evaluate('localStorage.clear()')
        thin.close()

        nailed = opened_with('Thin boards', [board_at('Bottom', 400, 200, '+x-z+y', thickness=6), board_at('Top', 400, 200, '+x-z+y', thickness=6, y=6)], [])
        pick_on(nailed, 'Top')
        nailed.locator('#joints').evaluate('''(list) => {
            window.noteSeen = [];
            new MutationObserver(() => noteSeen.push(list.querySelector('.joint-body > .warn')?.textContent))
                .observe(list, { childList: true, characterData: true, subtree: true });
        }''')
        nailed.click('#joint-add-open')
        nailed.select_option('#joint-kind', 'nails')
        nailed.click('#joint-add-ok')
        nailed_card = nailed.locator('details.joint')
        expect(nailed_card).to_have_attribute('open', '')
        expect(nailed_card.locator('.joint-body > .warn')).to_have_text('Longer than both pieces together (12 mm): it will come out the other side.')
        nailed.wait_for_function(REREAD)
        nailed.evaluate('localStorage.clear()')
        nailed.close()

        swung = opened_with('Suggested swing', [board_at('Side', 1000, 244, '+y+z+x'), board_at('Door', 800, 400, '+y-x+z', z=244)], [])
        pick_on(swung, 'Door')
        swung.click('#joint-add-open')
        swung.select_option('#joint-kind', 'hinge')
        swung.select_option('#joint-other', label='Side')
        swung.click('#joint-add-ok')
        swung_card = swung.locator('details.joint')
        swung_card.locator('[data-jf=count]').fill('5')
        swung_card.locator('[data-jf-act=suggest]').click()
        expect(swung_card.locator('.joint-said')).to_have_text('Set to the suggested sizes.')
        one_line = swung_card.evaluate(CARD_BUTTONS)
        assert len(one_line) == 3 and all(action['lines'] == 1 and action['height'] == 32 for action in one_line), f'one-line card buttons are not 32 px tall: {one_line}'
        swung_open =lambda: swung.evaluate('woodworkingPlanner.project.joints[0].open')
        start_open = swung_open()
        x, y = picked_spot(swung)
        swung.mouse.down()
        for step in range(1, 81):
            swung.mouse.move(x - 400 * step / 80, y)
            if swung_open() != start_open:
                break
        assert swung_open() != start_open, 'the drag did not swing the door'
        said_mid_drag = swung_card.locator('.joint-said').text_content()
        swung.mouse.up()
        assert said_mid_drag == '', f'the suggested sizes note stayed while the door swung: {said_mid_drag}'
        swung.evaluate('localStorage.clear()')
        swung.close()

        lined_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Lined', 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10},
            {'name': 'Far leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x', 'x': 645}], 'joints': [
            {'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': True, 'glued': True},
            {'kind': 'dowels', 'part': 1, 'to': 2, 'count': 2, 'diameter': 8, 'length': 40, 'glued': True}]})
        CUT_FROM_LINES = '''[...document.querySelectorAll("#cut-from > *")].filter((node) => getComputedStyle(node).display !== "none").map((node) => {
            const box = node.getBoundingClientRect();
            return { text: node.textContent, top: box.top, bottom: box.bottom, height: box.height, line: parseFloat(getComputedStyle(node).fontSize) * 2 };
        })'''
        for width in [1280, 360]:
            lined = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900})
            lined.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            lined.on('pageerror', lambda e: errors.append(str(e)))
            lined.goto(URL)
            lined.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(lined_file)})')
            lined.reload()
            if width == 360:
                lined.click('.tabs [data-tab=parts]')
            lined.locator('#parts li').nth(1).locator('.row-main').click()
            if width == 360:
                lined.click('.tabs [data-tab=edit]')
            for unit in ['mm', 'in16']:
                if width == 360:
                    lined.click('#menu-toggle')
                lined.get_by_role('combobox', name='Units', exact=True).select_option(unit)
                if width == 360:
                    lined.click('#menu-toggle')
                if unit == 'mm':
                    expect(lined.locator('#cut-from')).to_have_text('Cut from 645 × 80 × 24 · includes a 45 tenon · 2 dowel holes ⌀8')
                text = lined.locator('#cut-from').text_content()
                lines = lined.evaluate(CUT_FROM_LINES)
                assert [line['text'] for line in lines] == text.split(' · ') and len(lines) == 3, f'at {width} in {unit} the Cut from parts are not one per line: {lines}'
                for line in lines:
                    assert 0 < line['height'] < line['line'], f'at {width} in {unit} "{line["text"]}" is hidden or wraps: {line}'
                for above, below in zip(lines, lines[1:]):
                    assert below['top'] >= above['bottom'] - 0.5, f'at {width} in {unit} "{below["text"]}" is not under "{above["text"]}"'
            lined.close()

        shown = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        shown.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        shown.on('pageerror', lambda e: errors.append(str(e)))
        shown.goto(URL)
        shown.reload()
        expect(shown.locator('#rounded-note')).to_be_hidden()
        shown.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(shown.locator('#rounded-note')).to_have_text('≈ marks a size rounded to the nearest 1/16 in.')
        expect(shown.locator('#parts .dim').first).to_contain_text('≈ ')
        expect(shown.locator('#cut-rows')).to_contain_text('bd ft')
        expect(shown.locator('#cut-rows')).to_contain_text('ft²')
        expect(shown.locator('#totals')).to_contain_text('bd ft volume')
        expect(shown.locator('#totals')).to_contain_text(re.compile(r'≈ [\d.]+ lb'))
        shown.click('#view-plan')
        expect(shown.locator('#rounded-note')).to_be_visible()
        expect(shown.locator('.stock-h').first).to_contain_text(' in')
        shown.click('#view-list')
        shown.wait_for_timeout(400)
        shown.screenshot(path=str(HERE / 'units-inches-1280-light.png'))
        shown.get_by_role('combobox', name='Units', exact=True).select_option('in32')
        expect(shown.locator('#rounded-note')).to_have_text('≈ marks a size rounded to the nearest 1/32 in.')
        shown.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        expect(shown.locator('#rounded-note')).to_be_hidden()
        expect(shown.locator('#cut-rows')).to_contain_text('m³')

        shown.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        shown.click('#new-project')
        for _ in range(3):
            shown.click('#add')
        for index, floor in [(1, '3/4'), (2, '1 1/2')]:
            shown.locator('#parts li').nth(index).locator('.row-main').click()
            shown.fill('#editor [name=x]', '0')
            shown.fill('#editor [name=y]', floor)
        expect(shown.locator('#rounded-note')).to_be_hidden()
        shown.locator('#parts li').nth(1).locator('.row-main').click()
        shown.click('#joint-add-open')
        shown.select_option('#joint-kind', 'screws')
        shown.select_option('#joint-other', label='Board')
        shown.click('#joint-add-ok')
        card = shown.locator('details.joint[open]')
        gauge = card.get_by_label('Gauge', exact=True)
        expect(gauge).to_have_value('#8')
        expect(card.locator('summary .dim')).to_contain_text('#8 × ')
        gauge.fill('10')
        expect(shown.locator('#hardware-rows')).to_contain_text('#10 × ')
        assert shown.evaluate('woodworkingPlanner.project.joints[0].diameter') == 5
        gauge.select_text()
        for key in ['#', '1', '2']:
            gauge.press_sequentially(key)
            expect(gauge).not_to_have_attribute('aria-invalid', 'true')
        expect(shown.locator('#hardware-rows')).to_contain_text('#12 × ')
        gauge.select_text()
        for key in ['5', '/', '3', '2']:
            gauge.press_sequentially(key)
            expect(gauge).not_to_have_attribute('aria-invalid', 'true')
            expect(card.locator('.joint-error')).to_have_text('')
        shown.keyboard.press('Tab')
        expect(gauge).to_have_attribute('aria-invalid', 'true')
        gauge.fill('#7')
        expect(card.locator('.joint-error')).to_have_text('Enter a gauge #3, #4, #6, #8, #9, #10, #12 or #14, or a diameter such as 4mm.')
        gauge.fill('4mm')
        shown.keyboard.press('Tab')
        expect(gauge).to_have_value('#8')
        shown.locator('#parts li').nth(2).locator('.row-main').click()
        shown.click('#joint-add-open')
        shown.select_option('#joint-kind', 'nails')
        shown.click('#joint-add-ok')
        nail = shown.locator('details.joint[open]').get_by_label('Diameter (mm)', exact=True)
        expect(nail).to_have_attribute('inputmode', 'decimal')
        nail.fill('2.5')
        assert shown.evaluate('woodworkingPlanner.project.joints[1].diameter') == 2.5
        expect(shown.locator('#hardware-rows')).to_contain_text('2.5 mm × ')

        shown.click('#view-plan')
        shown.fill('#kerf', '1/8')
        assert shown.evaluate('woodworkingPlanner.project.cutting.kerf') == 3.175
        shown.keyboard.press('Tab')
        expect(shown.locator('#kerf')).to_have_value('1/8')
        shown.locator('.stock-group select').first.select_option('own')
        shown.locator('.stock-group .own input').first.fill('96')
        shown.locator('.stock-group .own input').nth(1).fill('48')
        assert list(shown.evaluate('Object.values(woodworkingPlanner.project.cutting.stock)[0][0]').values())[:2] == [2438.4, 1219.2]
        expect(shown.locator('.stock-h').first).to_contain_text('96 × 48')
        shown.click('#view-list')

        shown.click('[data-add-shape=free]')
        expect(shown.locator('#outline-dialog')).to_be_visible()
        expect(shown.locator('.points-head')).to_contain_text('From left (in)')
        expect(shown.locator('#outline-snap')).to_have_attribute('title', 'Points land on a 1/2 in grid while dragging (hold Alt for the opposite)')
        point = lambda n, axis: shown.get_by_label(f'Point {n}, {axis}, in inches', exact=True)
        expect(point(2, 'from left')).to_have_value('16')
        point(2, 'from left').fill('16 1/2')
        expect(point(2, 'from left')).to_have_value('16 1/2')
        shown.click('#outline-done')
        expect(shown.locator('#outline-dialog')).to_be_hidden()
        assert shown.evaluate('woodworkingPlanner.project.parts.at(-1).points[1].x') == 419.1
        expect(shown.locator('#editor [name=length]')).to_have_value('16 1/2')
        shown.close()

        stocked = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        stocked.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        stocked.on('pageerror', lambda e: errors.append(str(e)))
        stocked.goto(URL)
        stocked.reload()
        stocked.click('#view-plan')
        metric_stock = stocked.evaluate('[...document.querySelectorAll(".stock-group select")].map((s) => s.value)')
        metric_totals = stocked.locator('#plan-totals').text_content()
        stocked.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(stocked.locator('.stock-h .dim').first).to_contain_text('≈ ')
        assert stocked.evaluate('[...document.querySelectorAll(".stock-group select")].map((s) => s.value)') == metric_stock
        assert stocked.locator('#plan-totals').text_content() == metric_totals
        assert stocked.locator('.stock-group').nth(1).locator('optgroup').first.get_attribute('label') == 'Boards'
        stocked.click('#new-project')
        expect(stocked.locator('#kerf')).to_have_value('1/8')
        assert stocked.evaluate('woodworkingPlanner.project.cutting.kerf') == 3.175
        stocked.click('#add')
        inch_group = stocked.locator('.stock-group').first
        assert inch_group.locator('optgroup').evaluate_all('(groups) => groups.map((g) => g.label)') == ['Boards (inches)', 'Glued panels (inches)', 'Boards', 'Glued panels']
        expect(inch_group.locator('select')).to_have_value('2438.4x234.95')
        expect(inch_group.locator('option:checked')).to_have_text('96 × 9 1/4 · 1×10')
        inch_options = inch_group.locator('optgroup').first.locator('option').all_text_contents()
        assert inch_options[0] == '96 × 1\xa01/2 · 1×2' and not any('≈' in text for text in inch_options), inch_options
        expect(inch_group.locator('.stock-h .dim')).to_have_text(re.compile(r'^Buy 1 board · 96 × 9\s1/4 · '))
        inch_group.locator('.stock-add').click()
        expect(inch_group.get_by_role('combobox', name='Stock size 2 of 2', exact=True)).to_have_value('2438.4x38.1')
        expect(inch_group.get_by_role('combobox', name='Stock size 2 of 2', exact=True)).to_be_focused()
        expect(inch_group.locator('.stock-note')).to_have_text('Added 96 × 1\xa01/2. 2 stock sizes.')
        assert stocked.evaluate('woodworkingPlanner.project.cutting.stock')['pine:19.05'] == [
            {'length': 2438.4, 'width': 234.95, 'own': False},
            {'length': 2438.4, 'width': 38.1, 'own': False},
        ]
        inch_group.locator('.stock-add').click()
        expect(inch_group.get_by_role('combobox', name='Stock size 3 of 3', exact=True)).to_have_value('2438.4x63.5')
        stocked.reload()
        reopened = stocked.locator('.stock-group').first
        stocked.click('#view-plan')
        expect(reopened.locator('.stock-row select')).to_have_count(3)
        assert reopened.locator('.stock-row select').evaluate_all('(all) => all.map((s) => s.value)') == ['2438.4x234.95', '2438.4x38.1', '2438.4x63.5']
        stocked.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        stocked.click('#new-project')
        expect(stocked.locator('#kerf')).to_have_value('3')
        assert stocked.evaluate('woodworkingPlanner.project.cutting.kerf') == 3
        stocked.close()

        INCH_OVERALL = 'Overall 32 wide × 39\u00a03/4 high × 9\u00a01/2 deep (in)'
        ROUNDED_ANYWHERE = '[...document.querySelectorAll("#parts .dim, #cut-rows td, #plan .stock-h, #plan figure, #plan-rods")].map((n) => n.textContent).filter((t) => t.includes("≈"))'
        example = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        example.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        example.on('pageerror', lambda e: errors.append(str(e)))
        example.goto(URL)
        example.reload()
        example.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(example.locator('#overall')).to_contain_text('≈')
        example.click('#starter')
        expect(example.locator('#overall')).to_have_text(INCH_OVERALL)
        expect(example.locator('#parts li')).to_have_count(7)
        assert example.evaluate('woodworkingPlanner.project.cutting.kerf') == 3.175
        expect(example.locator('#rounded-note')).to_be_hidden()
        example.click('#view-plan')
        expect(example.locator('#plan-totals')).to_contain_text('Buy 1 sheet and 3 boards')
        expect(example.locator('figure.stock-sheet').first).to_be_visible()
        expect(example.locator('#rounded-note')).to_be_hidden()
        assert example.evaluate(ROUNDED_ANYWHERE) == [], 'the inch example shows a rounded size'
        example.click('#view-list')
        assert example.evaluate(ROUNDED_ANYWHERE) == [], 'the inch example shows a rounded size'
        example.close()

        fresh = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        fresh.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        fresh.on('pageerror', lambda e: errors.append(str(e)))
        fresh.goto(URL)
        fresh.locator('#parts li').first.locator('.row-main').click()
        fresh.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(fresh.locator('#overall')).to_have_text(INCH_OVERALL)
        swap_note = fresh.locator('#units-note')
        expect(swap_note).to_have_attribute('aria-live', 'polite')
        expect(swap_note).to_have_text('Switched to the inch example.')
        expect(fresh.locator('#undo')).to_be_disabled()
        first_id = fresh.evaluate('woodworkingPlanner.project.parts[0].id')
        fresh.get_by_role('combobox', name='Units', exact=True).select_option('in32')
        assert fresh.evaluate('woodworkingPlanner.project.parts[0].id') == first_id, 'switching between 1/16 and 1/32 replaced the example'
        expect(swap_note).to_have_text('')
        fresh.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        expect(fresh.locator('#overall')).to_have_text('Overall 800 wide × 1000 high × 250 deep (mm)')
        expect(swap_note).to_have_text('Switched to the millimetre example.')
        fresh.locator('#parts li').first.locator('.row-main').click()
        fresh.fill('#editor [name=name]', 'Plywood back')
        fresh.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        expect(fresh.locator('#overall')).to_contain_text('≈ 31')
        expect(swap_note).to_have_text('')
        assert fresh.evaluate('woodworkingPlanner.project.parts[0].name') == 'Plywood back'
        fresh.evaluate('localStorage.removeItem("woodworking-planner:project")')
        fresh.reload()
        expect(fresh.locator('#overall')).to_have_text(INCH_OVERALL)
        fresh.close()

        ON_GRID = '(step) => woodworkingPlanner.project.parts.at(-1).points.flatMap((p) => [p.x, p.y]).filter((v) => Math.abs(v / step - Math.round(v / step)) > 1e-6)'
        stepped = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        stepped.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        stepped.on('pageerror', lambda e: errors.append(str(e)))
        stepped.goto(URL)
        stepped.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        stepped.click('[data-add-shape=free]')
        expect(stepped.locator('#outline-snap')).to_have_attribute('title', 'Points land on a 1/2 in grid while dragging (hold Alt for the opposite)')
        point = lambda n, axis: stepped.get_by_label(f'Point {n}, {axis}, in inches', exact=True)
        expect(point(1, 'from left')).to_have_value('0')
        expect(point(2, 'from left')).to_have_value('16')
        grid = stepped.evaluate('''(() => {
            const xs = (cls) => [...document.querySelector(`#outline-svg .${cls}`).getAttribute("d").matchAll(/M([\\d.-]+) 0V/g)].map((m) => +m[1]);
            const [a, b] = [...document.querySelectorAll("#outline-svg circle.pt")].map((c) => +c.getAttribute("cx"));
            return { major: xs("grid-major"), minor: xs("grid-minor"), scale: (b - a) / 406.4 };
        })()''')
        major = grid['major']
        assert len(major) >= 2 and grid['minor'], grid
        assert all(abs((b - a) / grid['scale'] - 152.4) < 0.5 for a, b in zip(major, major[1:])), f'heavy grid lines are not 6 in apart: {grid}'
        assert not any(abs(m - n) < 0.2 for m in major for n in grid['minor']), 'a fine grid line is drawn on top of a heavy one'
        assert abs((grid['minor'][1] - grid['minor'][0]) / grid['scale'] - 12.7) < 0.3, f'fine grid lines are not 1/2 in apart: {grid}'
        stepped.focus('#outline-svg')
        stepped.keyboard.press('PageDown')
        stepped.keyboard.press('ArrowRight')
        expect(point(1, 'from left')).to_have_value('1/2')
        stepped.keyboard.press('Shift+ArrowUp')
        expect(point(1, 'from bottom')).to_have_value('1/16')
        circles = lambda: stepped.evaluate('[...document.querySelectorAll("#outline-svg circle.pt")].map((c) => [+c.getAttribute("cx"), +c.getAttribute("cy")])')
        box = laid_out_box(stepped.locator('#outline-svg'))
        def drag(index, dx, dy, alt=False):
            x, y = circles()[index]
            stepped.mouse.move(box['x'] + x, box['y'] + y)
            stepped.mouse.down()
            if alt:
                stepped.keyboard.down('Alt')
            stepped.mouse.move(box['x'] + x + dx, box['y'] + y + dy, steps=5)
            stepped.mouse.up()
            if alt:
                stepped.keyboard.up('Alt')
        drag(2, 23.3, -17.9)
        for axis in ('from left', 'from bottom'):
            assert re.fullmatch(r'\d+( 1/2)?|1/2', point(3, axis).input_value()), f'a snapped drag left point 3 {axis} at {point(3, axis).input_value()}'
        drag(3, 17.3, 11.1, alt=True)
        count = stepped.locator('#outline-points li').count()
        (x1, y1), (x2, y2) = circles()[0], circles()[1]
        stepped.mouse.dblclick(box['x'] + x1 + (x2 - x1) * 0.3 + 1.7, box['y'] + y1 + (y2 - y1) * 0.3)
        expect(stepped.locator('#outline-points li')).to_have_count(count + 1)
        point(1, 'bend').fill('1/16')
        stepped.click('#outline-done')
        expect(stepped.locator('#outline-dialog')).to_be_hidden()
        assert stepped.evaluate('woodworkingPlanner.project.parts.at(-1).points[0].bend') == 1.5875, 'a 1/16 in bend did not keep its value through Done'
        assert stepped.evaluate(ON_GRID, 25.4 / 16) == [], 'a point of the outline is off the 1/16 in grid'
        stepped.click('#edit-outline')
        expect(point(1, 'bend')).to_have_value('1/16')
        stepped.click('#outline-cancel')
        stepped.close()

        fine = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        fine.on('pageerror', lambda e: errors.append(str(e)))
        fine.goto(URL)
        fine.get_by_role('combobox', name='Units', exact=True).select_option('in32')
        fine.click('[data-add-shape=free]')
        fine.focus('#outline-svg')
        fine.keyboard.press('PageDown')
        fine.keyboard.press('Shift+ArrowRight')
        fine.click('#outline-done')
        expect(fine.locator('#outline-dialog')).to_be_hidden()
        assert fine.evaluate('woodworkingPlanner.project.parts.at(-1).points[0].x') == 0.79375, 'Shift+arrow in 1/32 in did not move 1/32 in'
        fine.close()

        hardware = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        hardware.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        hardware.on('pageerror', lambda e: errors.append(str(e)))
        hardware.goto(URL)
        hardware.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        hardware.click('#new-project')
        for _ in range(3):
            hardware.click('#add')
        hardware.locator('#parts li').nth(1).locator('.row-main').click()
        hardware.fill('#editor [name=x]', '0')
        hardware.fill('#editor [name=y]', '3/4')
        hardware.click('#joint-add-open')
        hardware.select_option('#joint-kind', 'screws')
        hardware.select_option('#joint-other', label='Board')
        hardware.click('#joint-add-ok')
        card = hardware.locator('details.joint[open]')
        expect(card.locator('summary .dim')).to_have_text(re.compile(r'#8 × '))
        expect(hardware.locator('#hardware-rows')).to_contain_text('#8 × ')
        assert '≈' not in hardware.locator('#hardware-rows').text_content(), hardware.locator('#hardware-rows').text_content()
        expect(card.locator('[data-jf-act=suggest]')).to_be_hidden()
        joint = hardware.evaluate('JSON.stringify(woodworkingPlanner.project.joints[0])')
        hardware.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        expect(hardware.locator('#hardware-rows')).to_contain_text('4 × 38.1')
        assert hardware.evaluate('JSON.stringify(woodworkingPlanner.project.joints[0])') == joint
        hardware.locator('details.joint').first.evaluate('(card) => { card.open = true; }')
        expect(hardware.locator('details.joint[open] [data-jf-act=remove]')).to_be_visible()
        expect(hardware.locator('details.joint[open] [data-jf-act=suggest]')).to_be_hidden()
        hardware.close()

        tenoned_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Tenoned', 'parts': [
            {'name': 'Leg', 'length': 700, 'width': 45, 'thickness': 45, 'pose': '+y+z+x'},
            {'name': 'Rail', 'length': 600, 'width': 80, 'thickness': 24, 'pose': '+x+y+z', 'x': 45, 'y': 600, 'z': 10}],
            'joints': [{'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True}]})
        roled = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        roled.add_init_script('delete Element.prototype.role')
        roled.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        roled.on('pageerror', lambda e: errors.append(str(e)))
        roled.goto(URL)
        roled.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(tenoned_file)})')
        roled.reload()
        roled.locator('#parts li').nth(1).locator('.row-main').click()
        expect(roled.locator('details.joint .joint-body > .warn')).to_have_count(1)
        expect(roled.locator('details.joint .joint-body > .warn')).to_have_attribute('role', 'status')
        roled.click('#view-plan')
        expect(roled.locator('.stock-warnings').first).to_be_attached()
        assert roled.evaluate('[...document.querySelectorAll(".stock-warnings")].every((node) => node.getAttribute("role") === "status")'), 'a stock warning box has no role attribute'
        roled.close()

        board = lambda name, length, width, pose, thickness=18, **at: {'name': name, 'length': length, 'width': width, 'thickness': thickness, 'pose': pose, **at}
        named = lambda page, name: page.locator('#parts li').filter(has=page.locator('.nm', has_text=re.compile(f'^{name}$'))).locator('.row-main').click()
        limited_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Limits', 'parts': [
            board('Left', 1000, 244, '+y+z+x'), board('Right', 1000, 244, '+y+z+x', x=418), board('Door', 800, 400, '+y-x+z', x=18, z=226),
            board('Shelf', 400, 200, '+x-z+y', x=18, y=500)], 'joints': [
            {'kind': 'hinge', 'part': 2, 'to': 0, 'hingeType': 'butt', 'edge': '+z', 'open': 90, 'count': 2, 'size': 75, 'screwsEach': 6, 'screwDiameter': 3.5, 'screwLength': 16, 'opensTo': 180},
            {'kind': 'screws', 'part': 3, 'to': 0, 'count': 2, 'diameter': 4, 'length': 40, 'glued': False},
            {'kind': 'bracket', 'part': 3, 'to': 1, 'count': 2, 'leg': 40, 'width': 15, 'screwsEach': 4, 'screwDiameter': 3.5, 'screwLength': 16, 'glued': False}]})
        limited = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        limited.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        limited.on('pageerror', lambda e: errors.append(str(e)))
        limited.goto(URL)
        limited.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(limited_file)})')
        limited.reload()
        expect(limited.locator('#parts li')).to_have_count(4)
        named(limited, 'Shelf')
        screws = limited.locator('details.joint').filter(has_text='Screws · to Left')
        bracket = limited.locator('details.joint').filter(has_text='Angle bracket · to Right')
        screws.locator('summary').click()
        screw_count = screws.locator('[data-jf=count]')
        expect(screw_count).to_have_attribute('min', '1')
        expect(screw_count).to_have_attribute('max', '500')
        bracket.locator('summary').click()
        expect(bracket.locator('[data-jf=count]')).to_have_attribute('max', '500')
        expect(bracket.locator('[data-jf=screwsEach]')).to_have_attribute('min', '0')
        expect(bracket.locator('[data-jf=screwsEach]')).to_have_attribute('max', '100')
        screws.locator('summary').click()
        screw_count.fill('500')
        limited.wait_for_function('woodworkingPlanner.project.joints[1].count === 500')
        screw_count.press('ArrowUp')
        expect(screw_count).to_have_value('500')
        expect(screw_count).not_to_have_attribute('aria-invalid', 'true')
        assert limited.evaluate('woodworkingPlanner.project.joints[1].count') == 500
        named(limited, 'Door')
        hinge = limited.locator('details.joint')
        hinge.locator('summary').click()
        expect(hinge.locator('[data-jf=count]')).to_have_attribute('max', '100')
        expect(hinge.locator('[data-jf=screwsEach]')).to_have_attribute('max', '500')
        expect(hinge.locator('[data-jf=opensTo]')).to_have_attribute('max', '270')
        expect(hinge.locator('input[type=number][data-jf=open]')).to_have_attribute('max', '180')
        expect(hinge.locator('input[type=range][data-jf=open]')).to_have_attribute('max', '180')
        hinge.locator('[data-jf=opensTo]').fill('120')
        limited.wait_for_function('woodworkingPlanner.project.joints[0].opensTo === 120')
        expect(hinge.locator('input[type=number][data-jf=open]')).to_have_attribute('max', '120')
        expect(hinge.locator('input[type=range][data-jf=open]')).to_have_attribute('max', '120')
        limited.close()

        for scheme in ('light', 'dark'):
            previewed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900}, color_scheme=scheme)
            previewed.on('pageerror', lambda e: errors.append(str(e)))
            previewed.goto(URL)
            previewed.click('[data-add-shape=free]')
            previewed.keyboard.press('Escape')
            expect(previewed.locator('#outline-dialog')).to_be_hidden()
            expect(previewed.locator('#free-preview path')).to_be_visible()
            for wood in previewed.evaluate('[...document.querySelectorAll("#field-species option")].map((o) => o.value)'):
                previewed.select_option('#field-species', wood)
                stroke, fill = previewed.locator('#free-preview path').evaluate('(p) => [getComputedStyle(p).stroke, getComputedStyle(p).fill]')
                assert contrast(stroke, fill) >= 3, f'{scheme}: the free-shape preview outline is lost on {wood}: {stroke} on {fill}'
            previewed.click('#reference')
            preview_path = previewed.locator('#free-preview path')
            expect(previewed.locator('#free-preview')).to_have_class(re.compile(r'\breference\b'))
            assert preview_path.get_attribute('fill') is None, 'a reference free shape is still filled with its wood colour'
            look = lambda selector: previewed.locator(selector).evaluate('(p) => { const s = getComputedStyle(p); return [s.fill, s.fillOpacity, s.stroke]; }')
            assert look('#free-preview path') == look('#parts li.sel svg.sil path'), f'{scheme}: the reference preview differs from its silhouette: {look("#free-preview path")}'
            assert preview_path.evaluate('(p) => getComputedStyle(p).strokeDasharray') != 'none', 'a reference free shape is drawn with a solid outline'
            previewed.click('#reference')
            expect(preview_path).to_have_attribute('fill', re.compile('#'))
            previewed.close()

        grained_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Grain by cut size', 'parts': [
            board('Leg', 700, 45, '+y+z+x', thickness=45), board('Rail', 200, 210, '+x+y+z', thickness=24, x=45, y=300, z=10),
            board('Back', 600, 400, '+y-x+z', thickness=45, x=400), board('Shelf', 200, 190, '+x-z+y', x=500, y=300, z=45)], 'joints': [
            {'kind': 'tenon', 'part': 1, 'to': 0, 'length': 30, 'thickness': 8, 'width': 60, 'through': False, 'glued': True},
            {'kind': 'dado', 'part': 3, 'to': 2, 'depth': 20, 'glued': True}]})
        grained = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        grained.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        grained.on('pageerror', lambda e: errors.append(str(e)))
        grained.goto(URL)
        grained.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(grained_file)})')
        grained.reload()
        expect(grained.locator('#parts li')).to_have_count(4)
        named(grained, 'Rail')
        expect(grained.locator('#cut-from')).to_contain_text('230 × 210')
        expect(grained.locator('#grain-note')).to_be_hidden()
        named(grained, 'Shelf')
        expect(grained.locator('#cut-from')).to_contain_text('200 × 210')
        expect(grained.locator('#grain-note')).to_have_text('The grain runs along the length (200 mm), this piece’s shorter side. If it should run the long way, make the longer side the length.')
        grained.close()

        wing = lambda name, far: {'name': name, 'shape': 'free', 'thickness': 18, 'points': [
            {'x': 0, 'y': 0, 'bend': 0}, {'x': far, 'y': 0, 'bend': 0}, {'x': far, 'y': 200 if name != 'Right wing' else 120, 'bend': 0}, {'x': 0, 'y': 120 if name != 'Right wing' else 200, 'bend': 0}]}
        alike_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Look-alikes', 'joints': [], 'parts': [
            board('Short', 600, 70, '+x+y+z', thickness=20), board('Long', 600.04, 70, '+x+y+z', thickness=20, z=100),
            board('Inch', 300, 100, '+x+y+z', thickness=17.4625, z=200), board('Metric', 400, 100, '+x+y+z', thickness=18, z=300)]})
        wings_three_file = json.dumps({'format': 'woodworking-planner', 'version': 4, 'name': 'Three wings', 'joints': [], 'parts': [
            wing('Left wing', 300), wing('Right wing', 300), wing('Far wing', 300.02)]})
        alike = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        alike.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        alike.on('pageerror', lambda e: errors.append(str(e)))
        alike.goto(URL)
        unit_select = alike.get_by_role('combobox', name='Units', exact=True)
        row_lines = lambda table: alike.evaluate(f'''[...document.querySelectorAll("{table} tr")].map((tr) => [tr.children[{1 if table == '#cut-rows' else 2}].firstChild.textContent,
            [...tr.querySelectorAll(".shape-note")].map((n) => n.textContent).find((t) => t.startsWith("Exact, in mm: ")) ?? null])''')
        alike.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(alike_file)})')
        alike.reload()
        expect(alike.locator('#cut-rows tr')).to_have_count(4)
        rows = row_lines('#cut-rows')
        assert [line for _, line in rows if line] == ['Exact, in mm: 600.04 × 70 × 20'], rows
        assert next(text for text, line in rows if line).startswith('≈ 600 × 70 × 20'), rows
        unit_select.select_option('in16')
        expect(alike.locator('#cut-rows tr')).to_have_count(4)
        rows = row_lines('#cut-rows')
        assert sorted(line for _, line in rows if line) == ['Exact, in mm: 600 × 70 × 20', 'Exact, in mm: 600.04 × 70 × 20'], rows
        alike.click('#view-plan')
        expect(alike.locator('.stock-h .jn')).to_have_count(3)
        assert sorted(alike.locator('.stock-h .jn').all_text_contents()) == ['Pine · 11/16 in', 'Pine · ≈ 11/16 in (18 mm)', 'Pine · ≈ 13/16 in'], alike.locator('.stock-h .jn').all_text_contents()
        alike.click('#view-list')
        alike.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(wings_three_file)})')
        alike.reload()
        expect(alike.locator('#cut-rows tr')).to_have_count(3)
        rows = row_lines('#cut-rows')
        lines = [line for _, line in rows]
        assert None not in lines and len(set(lines)) == 2 and sorted(lines).count('Exact, in mm: 300 × 200 × 18 · Free shape, 4 points') == 2, rows
        unit_select.select_option('mm')
        expect(alike.locator('#cut-rows tr')).to_have_count(3)
        rows = row_lines('#cut-rows')
        assert [line for _, line in rows if line] == ['Exact, in mm: 300.02 × 200 × 18 · Free shape, 4 points'], rows
        alike.close()

        owned = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        owned.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        owned.on('pageerror', lambda e: errors.append(str(e)))
        owned.goto(URL)
        owned.evaluate('localStorage.setItem("woodworking-planner:cut-view", "plan")')
        owned.reload()
        owned.click('#new-project')
        owned.click('#add')
        owned.keyboard.press('Escape')
        stock = owned.locator('.stock-group').first
        stock.locator('select').select_option('own')
        own_length, own_width = stock.locator('.own input').nth(0), stock.locator('.own input').nth(1)
        width_error = stock.locator('.own .field-error').nth(1)
        saved_stock = lambda: owned.evaluate('Object.values(woodworkingPlanner.project.cutting.stock)[0]')
        own_length.fill('2000')
        own_width.fill('400')
        assert saved_stock() == [{'length': 2000, 'width': 400, 'own': True}], saved_stock()
        own_width.fill('50')
        expect(width_error).to_have_text('Enter a width from 100 to 10000.')
        own_length.fill('2100')
        expect(stock.locator('.stock-h .dim')).to_contain_text('2100 × 400')
        assert saved_stock() == [{'length': 2100, 'width': 400, 'own': True}], saved_stock()
        expect(own_width).to_have_value('50')
        expect(width_error).to_have_text('Enter a width from 100 to 10000.')
        expect(own_width).to_have_attribute('aria-invalid', 'true')
        own_width.fill('500')
        expect(width_error).to_have_text('')
        expect(own_width).not_to_have_attribute('aria-invalid', 'true')
        assert saved_stock() == [{'length': 2100, 'width': 500, 'own': True}], saved_stock()
        own_width.fill('50')
        own_length.fill('2200')
        expect(own_width).to_have_value('50')
        expect(width_error).to_have_text('Enter a width from 100 to 10000.')
        owned.click('#undo')
        expect(own_width).to_have_value('500')
        expect(width_error).to_have_text('')
        expect(own_width).not_to_have_attribute('aria-invalid', 'true')
        assert saved_stock() == [{'length': 2100, 'width': 500, 'own': True}], saved_stock()
        owned.close()

        arch_file = json.dumps({'format': 'woodworking-planner', 'version': 8, 'name': 'Arch on a board', 'joints': [], 'parts': [
            board('Board', 600, 200, '+x-z+y'),
            {'name': 'Arch', 'shape': 'arc', 'outerRadius': 200, 'bandWidth': 40, 'sweep': 180, 'thickness': 18, 'pose': '+x+y+z', 'y': 18, 'z': 90}]})
        arched = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        arched.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        arched.on('pageerror', lambda e: errors.append(str(e)))
        arched.goto(URL)
        arched.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(arch_file)})')
        arched.reload()
        expect(arched.locator('#parts li')).to_have_count(2)
        named(arched, 'Arch')
        arched.click('#joint-add-open')
        arched.select_option('#joint-kind', 'screws')
        arched.click('#joint-add-ok')
        card = arched.locator('details.joint')
        expect(card.locator('summary .dim')).to_have_text('2 × 4 × 45')
        expect(card.locator('summary .warn')).to_be_hidden()
        arched.close()

        stocked = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        stocked.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        stocked.on('pageerror', lambda e: errors.append(str(e)))
        stocked.goto(URL)
        stocked.evaluate('localStorage.setItem("woodworking-planner:cut-view", "plan")')
        stocked.reload()
        stocked.click('#new-project')
        stocked.click('#add')
        stocked.keyboard.press('Escape')
        stock = stocked.locator('.stock-group').first
        stock_rows = stock.locator('.stock-row')
        own_input = lambda row, side: stock_rows.nth(row).locator('.own input').nth(0 if side == 'length' else 1)
        own_error = lambda row, side: stock_rows.nth(row).locator('.own .field-error').nth(0 if side == 'length' else 1)
        saved_sizes = lambda: stocked.evaluate('Object.values(woodworkingPlanner.project.cutting.stock)[0].map((s) => [s.length, s.width])')
        stock_rows.nth(0).locator('select').select_option('own')
        own_input(0, 'length').fill('2000')
        own_input(0, 'width').fill('400')
        stock.locator('.stock-add').click()
        expect(stock_rows).to_have_count(2)
        stock_rows.nth(1).locator('select').select_option('own')
        own_input(1, 'length').fill('2000')
        own_input(1, 'width').fill('500')
        assert saved_sizes() == [[2000, 400], [2000, 500]], saved_sizes()
        own_input(1, 'width').fill('400')
        expect(own_error(1, 'width')).to_have_text('That size is already in the list.')
        own_input(0, 'width').fill('450')
        expect(own_error(1, 'width')).to_have_text('')
        expect(own_input(1, 'width')).to_have_value('400')
        expect(own_input(1, 'width')).not_to_have_attribute('aria-invalid', 'true')
        assert saved_sizes() == [[2000, 450], [2000, 400]], saved_sizes()
        stocked.click('#undo')
        expect(own_input(1, 'width')).to_have_value('500')
        assert saved_sizes() == [[2000, 400], [2000, 500]], saved_sizes()
        own_input(1, 'width').fill('50')
        expect(own_error(1, 'width')).to_have_text('Enter a width from 100 to 10000.')
        own_error(1, 'width').evaluate('''(note) => {
            window.noteWrites = 0;
            new MutationObserver((records) => { window.noteWrites += records.length; }).observe(note, { childList: true, characterData: true, subtree: true });
        }''')
        own_input(0, 'length').select_text()
        own_input(0, 'length').press_sequentially('2200')
        assert saved_sizes() == [[2200, 400], [2000, 500]], saved_sizes()
        assert stocked.evaluate('window.noteWrites') == 0, 'a keystroke in another field leaves a refused field’s error note as it is'
        expect(own_input(1, 'width')).to_have_value('50')
        expect(own_error(1, 'width')).to_have_text('Enter a width from 100 to 10000.')
        expect(own_input(1, 'width')).to_have_attribute('aria-invalid', 'true')
        own_input(0, 'width').fill('450')
        expect(own_input(1, 'width')).to_have_value('50')
        expect(own_error(1, 'width')).to_have_text('Enter a width from 100 to 10000.')
        own_input(1, 'length').fill('2200')
        own_input(1, 'width').fill('450')
        expect(own_error(1, 'width')).to_have_text('That size is already in the list.')
        assert saved_sizes() == [[2200, 450], [2200, 500]], saved_sizes()
        own_input(0, 'length').fill('2300')
        expect(own_error(1, 'width')).to_have_text('')
        expect(own_input(1, 'width')).not_to_have_attribute('aria-invalid', 'true')
        assert saved_sizes() == [[2300, 450], [2200, 450]], saved_sizes()
        stocked.close()

        bulged = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        bulged.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        bulged.on('pageerror', lambda e: errors.append(str(e)))
        bulged.goto(URL)
        bulged.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        bulged.click('[data-add-shape=free]')
        point = lambda n, axis: bulged.get_by_label(f'Point {n}, {axis}, in inches', exact=True)
        expect(point(5, 'from left')).to_have_value('0')
        point(5, 'from left').fill('2')
        point(5, 'bend').fill('1')
        bulged.click('#outline-done')
        expect(bulged.locator('#outline-dialog')).to_be_hidden()
        bulged.click('#edit-outline')
        expect(bulged.locator('#outline-dialog')).to_be_visible()
        expect(point(1, 'from left')).to_have_value('1/4')
        expect(point(5, 'from left')).to_have_value('2 1/4')
        expect(point(5, 'bend')).to_have_value('1')
        expect(bulged.locator('#outline-svg .blank-label')).to_have_text(re.compile('^Blank ≈ 16\u00a01/4'))
        off_grid = bulged.evaluate('woodworkingPlanner.project.parts.at(-1).points.flatMap((p) => [p.x, p.y]).filter((v) => Math.abs(v / 1.5875 - Math.round(v / 1.5875)) > 1e-6)')
        assert off_grid == [], f'a bent inch outline came back off the 1/16 in grid: {off_grid}'
        bulged.close()

        def pocket_file(drilled, other, size, screw):
            return json.dumps({'format': 'woodworking-planner', 'version': 8, 'name': 'Pocket frame', 'parts': [
                board('Rail', size, 63.5, '+x-z+y', thickness=drilled), board('Stile', size, 63.5, '+z+x+y', thickness=other, x=size)],
                'joints': [{'kind': 'pocketScrews', 'part': 0, 'to': 1, 'count': 2, 'diameter': 4, 'length': screw, 'face': '-y', 'glued': False}]})
        pocketed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        pocketed.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        pocketed.on('pageerror', lambda e: errors.append(str(e)))
        pocketed.goto(URL)
        def open_pocket(file):
            pocketed.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(file)})')
            pocketed.reload()
            expect(pocketed.locator('#parts li')).to_have_count(2)
            named(pocketed, 'Rail')
            card = pocketed.locator('details.joint')
            card.locator('summary').click()
            return card
        pocketed.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        card = open_pocket(pocket_file(19.05, 12.7, 609.6, 31.75))
        expect(card.locator('[data-live]')).to_have_text('Sized for Rail, the drilled piece (3/4 in). Stile is thinner (1/2 in): use a shorter screw if this one would come through it.')
        expect(card.locator('[data-live]')).not_to_have_attribute('aria-live', re.compile('.'))
        expect(card.locator('[data-jf=length]')).to_have_value('1 1/4')
        expect(card.locator('[data-jf-act=suggest]')).to_be_hidden()
        expect(pocketed.locator('#parts li .warn')).to_have_count(0)
        card = open_pocket(pocket_file(19.05, 19.05, 609.6, 31.75))
        expect(card.locator('[data-live]')).to_be_hidden()
        expect(card.locator('[data-jf=length]')).to_have_value('1 1/4')
        pocketed.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        card = open_pocket(pocket_file(18, 12, 600, 32))
        expect(card.locator('[data-live]')).to_have_text('Sized for Rail, the drilled piece (18 mm). Stile is thinner (12 mm): use a shorter screw if this one would come through it.')
        expect(card.locator('[data-jf-act=suggest]')).to_be_hidden()
        pocketed.close()

        def first_visit(locale, stored=None):
            context = browser.new_context(locale=locale, viewport={'width': 1280, 'height': 900})
            visit = context.new_page()
            visit.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            visit.on('pageerror', lambda e: errors.append(str(e)))
            if stored is not None:
                visit.goto(URL + '?seed')
                visit.evaluate(f'localStorage.clear(); localStorage.setItem("woodworking-planner:project", {json.dumps(stored)})')
            visit.goto(URL)
            expect(visit.locator('#parts li').first).to_be_visible()
            return context, visit
        stored_units = lambda page: page.evaluate('localStorage.getItem("woodworking-planner:units")')
        context, visit = first_visit('en-US')
        expect(visit.get_by_role('combobox', name='Units', exact=True)).to_have_value('in16')
        expect(visit.locator('#overall')).to_have_text('Overall 32 wide × 39\u00a03/4 high × 9\u00a01/2 deep (in)')
        assert stored_units(visit) == 'in16', stored_units(visit)
        visit.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        visit.reload()
        expect(visit.get_by_role('combobox', name='Units', exact=True)).to_have_value('mm')
        expect(visit.locator('#overall')).to_contain_text('(mm)')
        context.close()
        context, visit = first_visit('es-US', stored=tenoned_file)
        expect(visit.locator('#parts li')).to_have_count(2)
        expect(visit.get_by_role('combobox', name='Units', exact=True)).to_have_value('mm')
        context.close()
        context, visit = first_visit('en-GB')
        expect(visit.get_by_role('combobox', name='Units', exact=True)).to_have_value('mm')
        expect(visit.locator('#overall')).to_contain_text('800 wide × 1000 high × 250 deep')
        assert stored_units(visit) == 'mm', stored_units(visit)
        context.close()
        context, visit = first_visit('en-US', stored='{"format":"woodworking-planner","version":99,"parts":[]}')
        expect(visit.locator('#file-error')).to_be_visible()
        expect(visit.get_by_role('combobox', name='Units', exact=True)).to_have_value('mm')
        context.close()

        nailed = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        nailed.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        nailed.on('pageerror', lambda e: errors.append(str(e)))
        nailed.goto(URL)
        nailed.get_by_role('combobox', name='Units', exact=True).select_option('in16')
        nailed.click('#new-project')
        for _ in range(3):
            nailed.click('#add')
        nailed.locator('#parts li').nth(1).locator('.row-main').click()
        nailed.fill('#editor [name=x]', '0')
        nailed.fill('#editor [name=y]', '3/4')
        nailed.click('#joint-add-open')
        nailed.select_option('#joint-kind', 'nails')
        nailed.select_option('#joint-other', label='Board')
        nailed.click('#joint-add-ok')
        card = nailed.locator('details.joint[open]')
        expect(card.locator('summary .dim')).to_have_text(re.compile(r'× 1\s1/2 \(4d\)$'))
        expect(nailed.locator('#hardware-rows')).to_contain_text('(4d)')
        expect(card.get_by_label('Diameter (mm)', exact=True)).to_be_visible()
        expect(card.locator('p.help', has_text='penny')).to_have_text('Length also takes a penny size, such as 6d.')
        length = card.get_by_label('Length (in)', exact=True)
        penny_help = card.locator('p.help', has_text='penny').get_attribute('id')
        assert penny_help, 'the penny help line has no id'
        expect(length).to_have_attribute('aria-describedby', penny_help)
        expect(length).to_have_accessible_description('Length also takes a penny size, such as 6d.')
        length.fill('8d')
        expect(length).to_have_attribute('aria-describedby', penny_help)
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        assert nailed.evaluate('woodworkingPlanner.project.joints[0].length') == 63.5
        nailed.keyboard.press('Tab')
        expect(length).to_have_value('2 1/2')
        expect(card.locator('summary .dim')).to_have_text(re.compile(r'× 2\s1/2 \(8d\)$'))
        length.fill('11d')
        expect(card.locator('.joint-error')).to_have_text('Enter a nail length such as 2 or 6d. Penny sizes run 2d to 10d, then 12d, 16d and 20d.')
        error_id = card.locator('.joint-error').get_attribute('id')
        expect(length).to_have_attribute('aria-describedby', f'{error_id} {penny_help}')
        length.fill('2')
        expect(length).to_have_attribute('aria-describedby', penny_help)
        length.fill('')
        for key in ['2', '0']:
            length.press_sequentially(key)
            expect(length).not_to_have_attribute('aria-invalid', 'true')
        length.press_sequentially('d')
        assert nailed.evaluate('woodworkingPlanner.project.joints[0].length') == 101.6
        for typed in ['600mm', '19 11/16', '20']:
            length.fill(typed)
            nailed.keyboard.press('Tab')
            expect(card.locator('.joint-error')).to_have_text('Enter a size above 0, up to 19 5/8 in.')
            length.focus()
        length.fill('19 5/8')
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        length.fill('20d')
        assert nailed.evaluate('woodworkingPlanner.project.joints[0].length') == 101.6
        nailed.get_by_role('combobox', name='Units', exact=True).select_option('mm')
        nailed.locator('details.joint').first.evaluate('(card) => { card.open = true; }')
        card = nailed.locator('details.joint[open]')
        expect(card.locator('p.help', has_text='penny')).to_have_count(0)
        expect(nailed.locator('#hardware-rows')).not_to_contain_text('d)')
        card.get_by_label('Length (mm)', exact=True).fill('6d')
        expect(card.get_by_label('Length (mm)', exact=True)).to_have_attribute('aria-invalid', 'true')
        nailed.close()

        for width in (1280, 360):
            for scheme in ('light', 'dark'):
                pictured = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 800}, color_scheme=scheme)
                pictured.on('pageerror', lambda e: errors.append(str(e)))
                pictured.add_init_script('localStorage.getItem("woodworking-planner:units") || localStorage.setItem("woodworking-planner:units", "in16")')
                pictured.goto(URL)
                expect(pictured.locator('#overall')).to_have_text(INCH_OVERALL)
                pictured.wait_for_timeout(300)
                pictured.screenshot(path=str(HERE / f'inch-example-{width}-{scheme}.png'), full_page=True)
                assert pictured.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the inch example scrolls sideways'
                pictured.close()

        for width, scheme in [(1280, 'light'), (360, 'light'), (320, 'dark')]:
            narrow = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 800}, color_scheme=scheme)
            narrow.on('pageerror', lambda e: errors.append(str(e)))
            narrow.goto(URL)
            narrow.reload()
            if width < 1000:
                narrow.click('#menu-toggle')
            narrow.get_by_role('combobox', name='Units', exact=True).select_option('in16')
            if width < 1000:
                narrow.click('.tabs [data-tab=cut]')
            expect(narrow.locator('#rounded-note')).to_be_visible()
            narrow.wait_for_timeout(300)
            if width == 320:
                narrow.screenshot(path=str(HERE / 'units-cut-320-dark.png'), full_page=True)
            narrow.click('#view-plan')
            expect(narrow.locator('figure.stock-sheet').first).to_be_visible()
            overflow = narrow.evaluate("""[...document.querySelectorAll('.piece-label')].filter((g) => {
                const chip = g.querySelector('rect.chip').getBBox();
                return [...g.querySelectorAll('text')].some((t) => t.getBBox().width > chip.width + 0.5);
            }).length""")
            assert overflow == 0, f'at {width} px a drawing label overflows its chip in inches'
            too_wide = narrow.evaluate("""[...document.querySelectorAll('figure.stock-sheet svg')].flatMap((svg) => {
                const pieces = [...svg.querySelectorAll('rect.piece')].map((rect) => rect.getBBox());
                const chips = [...svg.querySelectorAll('.piece-label')].filter((g) => {
                    const chip = g.querySelector('rect.chip').getBBox();
                    const [x, y] = [chip.x + chip.width / 2, chip.y + chip.height / 2];
                    const piece = pieces.find((box) => x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height);
                    return !piece || chip.width > piece.width + 0.5;
                });
                const offcuts = [...svg.querySelectorAll('text.note')].filter((text) => text.getBBox().width > text.previousElementSibling.getBBox().width + 0.5);
                return [...chips, ...offcuts].map((node) => node.textContent);
            })""")
            assert too_wide == [], f'at {width} px a drawing label is wider than its piece or offcut in inches: {too_wide}'
            assert narrow.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px inches scroll sideways'
            narrow.close()

        for width in (1280, 360, 320):
            for scheme in ('light', 'dark'):
                barred = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 800}, color_scheme=scheme)
                barred.on('pageerror', lambda e: errors.append(str(e)))
                barred.goto(URL)
                expect(barred.locator('#parts li')).to_have_count(7)
                if width == 1280:
                    assert laid_out_box(barred.locator('#bar'))['height'] == 49, f'the bar is not one row at 1280: {barred.locator("#bar").bounding_box()}'
                    barred.evaluate('document.getElementById("save-state").textContent = "Could not save in this browser"')
                    assert laid_out_box(barred.locator('#bar'))['height'] == 49, 'the bar wraps at 1280 with the long status'
                    barred.locator('#bar').screenshot(path=str(HERE / f'units-bar-{width}-{scheme}.png'))
                else:
                    barred.click('#menu-toggle')
                    select = barred.get_by_role('combobox', name='Units', exact=True)
                    expect(select).to_be_visible()
                    expect(barred.locator('.units-label')).to_be_visible()
                    assert laid_out_box(select)['height'] >= 44, 'the units select is under 44 px tall in the phone menu'
                    select.select_option('in16')
                    expect(barred.locator('#bar')).to_have_class(re.compile('menu-open'))
                    barred.screenshot(path=str(HERE / f'units-bar-{width}-{scheme}.png'))
                assert barred.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the bar scrolls sideways'
                barred.close()

        UNIT_LABELS_BROKEN = '''[...document.querySelectorAll('label')].filter((label) => label.querySelector('[data-unit]') && label.getClientRects().length).flatMap((label) => {
            const text = document.createRange();
            text.setStart(label, 0);
            text.setEndBefore(label.querySelector('input, select'));
            const tops = [...text.getClientRects()].filter((r) => r.width > 0).map((r) => r.top);
            const size = parseFloat(getComputedStyle(label).fontSize);
            const broken = Math.max(...tops) - Math.min(...tops) > 2 || text.getBoundingClientRect().height > size * 1.6;
            return broken ? [`${label.textContent.trim()}: ${Math.round(text.getBoundingClientRect().height)} px`] : [];
        })'''
        for width in (1280, 360):
            for unit in ('mm', 'in16'):
                labelled = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900})
                labelled.on('pageerror', lambda e: errors.append(str(e)))
                labelled.goto(URL)
                if width < 1000:
                    labelled.click('#menu-toggle')
                labelled.get_by_role('combobox', name='Units', exact=True).select_option(unit)
                if width < 1000:
                    labelled.click('#menu-toggle')
                    labelled.click('.tabs [data-tab=cut]')
                labelled.click('#view-plan')
                expect(labelled.locator('#kerf')).to_be_visible()
                checked = labelled.evaluate(UNIT_LABELS_BROKEN)
                assert not checked, f'at {width} px in {unit} these unit labels break across lines: {checked}'
                labelled.click('#view-list')
                if width < 1000:
                    labelled.click('.tabs [data-tab=parts]')
                labelled.locator('#parts li').nth(4).locator('.row-main').click()
                if width < 1000:
                    labelled.click('.tabs [data-tab=edit]')
                for corners, field in [('Rounded', 'cornerRadius'), ('Cut', 'cutLength')]:
                    labelled.click(f'#corners-box .choice:has-text("{corners}")')
                    expect(labelled.locator(f'#editor [name={field}]')).to_be_visible()
                    checked = labelled.evaluate(UNIT_LABELS_BROKEN)
                    assert not checked, f'at {width} px in {unit} these unit labels break across lines: {checked}'
                labelled.close()
        use_file = json.dumps({'format': 'woodworking-planner', 'version': 10, 'name': 'Use rack', 'joints': [], 'parts': [
            board_at('Shelf', 508, 340, '+x-z+y'), board_at('Tray', 446, 330, '+x-z+y', thickness=12, x=31, y=18, z=10),
            board_at('Batten left', 340, 45, '+z-y+x', y=18), board_at('Batten right', 340, 45, '+z-y+x', x=490, y=18),
            {**board_at('TSTAK box', 300, 200, '+x-z+y', thickness=120, x=104, y=30, z=60), 'reference': True},
            board_at('Side', 1000, 244, '+y+z+x', x=800), board_at('Door', 800, 400, '+y-x+z', x=800, z=244),
            board_at('Stool', 300, 300, '+x-z+y', thickness=30, x=1400)]})
        USE_JOINS = '''Promise.all([import("./src/joints.js"), import("./src/project.js")]).then(([{ joinParts }, { serialize }]) => {
            const id = (name) => woodworkingPlanner.project.parts.find((part) => part.name === name).id;
            let project = woodworkingPlanner.project;
            for (const [kind, picked, other] of [["runner", "Tray", "Shelf"], ["rests", "TSTAK box", "Tray"], ["hinge", "Door", "Side"], ["screws", "Batten left", "Shelf"]]) {
                const result = joinParts(project, kind, id(picked), id(other));
                if (result.error) return `${kind}: ${result.error}`;
                project = result.project;
            }
            project = { ...project, joints: project.joints.map((joint) => (joint.kind === "screws" ? { ...joint, count: joint.count + 1 } : joint)) };
            return serialize(project);
        })'''
        GRAB_SPOT = '''() => {
            const canvas = document.querySelector("#viewport canvas"), box = canvas.getBoundingClientRect(), hits = [];
            for (let y = box.top + 3; y < box.bottom; y += 6) for (let x = box.left + 3; x < box.right; x += 6) {
                if (document.elementFromPoint(x, y) !== canvas) continue;
                canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, buttons: 0 }));
                if (canvas.style.cursor === "grab") hits.push([x, y]);
            }
            if (!hits.length) return null;
            const middle = [0, 1].map((i) => hits.reduce((sum, hit) => sum + hit[i], 0) / hits.length);
            const off = (hit) => Math.hypot(hit[0] - middle[0], hit[1] - middle[1]);
            return hits.reduce((best, hit) => (off(hit) < off(best) ? hit : best));
        }'''
        def use_page(width, use=None):
            page = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 900 if width > 720 else 800}, has_touch=width < 720)
            page.on('console', lambda m: m.type == 'error' and errors.append(m.text))
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.goto(URL)
            page.evaluate(f'localStorage.setItem("woodworking-planner:project", {json.dumps(use_file)})')
            page.reload()
            expect(page.locator('#parts li')).to_have_count(8)
            page.evaluate('([text, use]) => { localStorage.setItem("woodworking-planner:project", text); if (use) localStorage.setItem("woodworking-planner:use", use); }', [page.evaluate(USE_JOINS), use])
            page.reload()
            expect(page.locator('#hardware-rows tr')).not_to_have_count(0)
            return page
        used = use_page(1280)
        use = used.locator('#use')
        use_view = used.locator('.view')
        use_hint = used.locator('#view-hint')
        use_canvas = used.locator('#viewport canvas')
        use_design = lambda: used.evaluate('JSON.stringify(woodworkingPlanner.project)')
        use_joint = lambda kind: used.evaluate(f'woodworkingPlanner.project.joints.find((joint) => joint.kind === "{kind}").open')
        use_stored = lambda: used.evaluate('localStorage.getItem("woodworking-planner:use")')
        def use_drag(by):
            spot = used.evaluate(GRAB_SPOT)
            assert spot, 'the picked piece can’t be grabbed anywhere in the 3D view'
            used.mouse.move(*spot)
            used.mouse.down()
            used.mouse.move(spot[0] + by[0], spot[1] + by[1], steps=10)
            used.mouse.up()
        def use_press(selector):
            used.focus(selector)
            used.keyboard.press('Enter')
        def use_type(locator, text):
            locator.focus()
            used.keyboard.press('Control+a')
            used.keyboard.type(text)
        USE_ON = 'Use mode is on. Turn Use off to '
        TEXT_SPACING = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }'
        HINT_FITS = '''(() => {
            const hint = document.querySelector("#view-hint"), box = hint.getBoundingClientRect(), view = document.querySelector(".view").getBoundingClientRect();
            const chip = document.querySelector("#view-sel"), chipBox = chip.getBoundingClientRect();
            return {
                clipped: hint.scrollWidth > hint.clientWidth || hint.scrollHeight > hint.clientHeight,
                height: box.height,
                edge: view.bottom - box.bottom,
                chipClear: chip.hidden || chipBox.bottom <= box.top || chipBox.top >= box.bottom,
            };
        })()'''
        edit_hint = use_hint.inner_text()
        expect(use).to_have_text('Use')
        expect(use).to_have_attribute('aria-pressed', 'false')
        expect(use_view).not_to_have_class(re.compile(r'\busing\b'))
        assert use_stored() is None
        pick_on(used, 'Side')
        floor_pressed = used.evaluate('getComputedStyle(document.querySelector("#mode-floor")).backgroundColor')
        use.click()
        expect(use).to_have_attribute('aria-pressed', 'true')
        expect(use_view).to_have_class(re.compile(r'\busing\b'))
        assert use_stored() == 'on'
        expect(use_hint).to_have_text('Use mode · editing is off · pick a door or a drawer, then drag it to open it · drag anything else to turn the view')
        expect(used.locator('#view-note')).to_have_text('Use mode on. Only doors and drawers move, and nothing can be changed.')
        expect(use_canvas).to_have_attribute('aria-label', re.compile(r'\. Use mode: only doors and drawers move$'))
        expect(used.locator('#use-note')).to_have_text('Use mode is on. Side stays where it is: dragging it turns the view. Nothing can be changed until you turn Use off.')
        expect(used.locator('#move-help')).to_be_hidden()
        look = lambda selector, name: used.evaluate(f'getComputedStyle(document.querySelector("{selector}")).{name}')
        accent = used.evaluate('(() => { const probe = document.createElement("i"); probe.style.color = "var(--accent)"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; })()')
        assert look('#use', 'backgroundColor') == accent and look('#view-hint', 'backgroundColor') == accent, 'Use mode does not show in the accent colour'
        assert used.evaluate('getComputedStyle(document.querySelector(".view"), "::after").borderTopColor') == accent, 'the 3D view has no Use mode frame'
        assert use_hint.evaluate('(hint) => hint.scrollWidth <= hint.clientWidth'), 'the Use mode strip is cut off at 1280'
        expect(used.locator('#mode-floor')).to_have_attribute('aria-pressed', 'true')
        expect(used.locator('#mode-floor')).to_have_attribute('aria-disabled', 'true')
        assert look('#mode-floor', 'backgroundColor') == floor_pressed and look('#mode-floor', 'fontWeight') == '600', 'Floor lost its pressed look in Use mode'
        assert look('#mode-floor', 'outlineStyle') == 'dashed', 'pressed Floor does not look off in Use mode'
        assert look('#mode-height', 'backgroundColor') != floor_pressed and look('#mode-height', 'outlineStyle') != 'dashed', 'Height looks pressed in Use mode'
        spacing = used.add_style_tag(content=TEXT_SPACING)
        used.wait_for_timeout(200)
        fits = used.evaluate(HINT_FITS)
        assert not fits['clipped'] and fits['height'] > 30, f'the Use mode strip is cut off or does not wrap under text spacing at 1280: {fits}'
        assert 0 <= fits['edge'] <= 2 and fits['chipClear'], f'the wrapped Use mode strip left the bottom edge or covers the chip at 1280: {fits}'
        expect(use_hint).to_have_text('Use mode · editing is off · pick a door or a drawer, then drag it to open it · drag anything else to turn the view')
        spacing.evaluate('(node) => node.remove()')
        used.reload()
        expect(use).to_have_attribute('aria-pressed', 'true')
        expect(use_view).to_have_class(re.compile(r'\busing\b'))
        use_canvas.focus()
        used.keyboard.press('u')
        expect(use).to_have_attribute('aria-pressed', 'false')
        expect(use_hint).to_have_text(edit_hint)
        expect(used.locator('#view-note')).to_have_text('Use mode off.')
        assert use_stored() == 'off'

        pick_on(used, 'Stool')
        use_canvas.focus()
        used.keyboard.press('ArrowRight')
        pick_on(used, 'Side')
        side_spot = used.evaluate(GRAB_SPOT)
        assert side_spot, 'the picked side can’t be grabbed outside Use mode'
        design = use_design()
        use_canvas.focus()
        used.keyboard.press('U')
        expect(use).to_have_attribute('aria-pressed', 'true')
        assert used.evaluate(GRAB_SPOT) is None, 'a frame piece can be grabbed in Use mode'
        used.wait_for_timeout(300)
        before_turn = use_canvas.screenshot()
        used.mouse.move(*side_spot)
        used.mouse.down()
        used.mouse.move(side_spot[0] - 160, side_spot[1] + 40, steps=10)
        used.mouse.up()
        used.wait_for_timeout(300)
        assert use_canvas.screenshot() != before_turn, 'dragging a frame piece in Use mode did not turn the view'
        assert use_design() == design, 'dragging a frame piece in Use mode changed the project'
        used.click('.view-tools [data-view=iso]')

        pick_on(used, 'Tray')
        expect(use_hint).to_have_text('Use mode · editing is off · drag the picked piece to pull it out on its runners · drag anything else to turn the view')
        expect(used.locator('#use-note')).to_contain_text('Tray still slides on its runners: drag it in the 3D view, or use Pulled out under Joints.')
        expect(used.locator('#swing-help')).to_have_text('Drag this piece in the 3D view to pull it out on its runners. It stops at the first piece in its way.')
        for by in [(0, 150), (0, -150)]:
            use_drag(by)
            if use_joint('runner'):
                break
        slid_out = use_joint('runner')
        assert slid_out > 0 and slid_out % 10 == 0, f'dragging the tray in Use mode did not pull it out in 10 mm steps: {slid_out}'
        expect(used.locator('#view-sel')).to_contain_text(f'pulled out {slid_out} mm')
        expect(used.locator('#undo')).not_to_have_attribute('aria-disabled', 'true')
        used.keyboard.press('Control+z')
        assert use_joint('runner') == 0, 'undo did not push the tray back in'
        assert use_design() == design
        undo_off = f'{USE_ON}undo a change to the design.'
        expect(used.locator('#undo')).to_have_attribute('aria-disabled', 'true')
        expect(used.locator('#undo')).to_have_attribute('title', undo_off)
        used.keyboard.press('Control+z')
        expect(used.locator('#bar-note')).to_have_text(undo_off)
        assert use_design() == design, 'undo in Use mode took back a move made before it was on'
        used.keyboard.press('Control+Shift+z')
        assert use_joint('runner') == slid_out, 'redo did not pull the tray out again'
        expect(used.locator('#bar-note')).to_be_empty()
        used.click('#undo')
        assert use_joint('runner') == 0
        used.evaluate('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))')
        tray_spot = used.evaluate(GRAB_SPOT)
        use_canvas.focus()
        used.mouse.move(*tray_spot)
        used.mouse.down()
        used.mouse.move(tray_spot[0], tray_spot[1] + 60, steps=6)
        used.keyboard.press('u')
        expect(used.locator('#editor-note')).to_have_text('Finish the drag first to turn Use off.')
        expect(use).to_have_attribute('aria-pressed', 'true')
        used.mouse.up()
        expect(use).to_have_attribute('aria-pressed', 'true')
        assert use_stored() == 'on'
        if use_joint('runner'):
            used.keyboard.press('Control+z')
        assert use_design() == design

        pick_on(used, 'TSTAK box')
        expect(used.locator('#use-note')).to_contain_text('TSTAK box still moves with Tray: drag it in the 3D view.')
        for by in [(0, 150), (0, -150)]:
            use_drag(by)
            if use_joint('runner'):
                break
        assert use_joint('runner') > 0, 'dragging the box resting on the tray did not pull the tray out'
        used.keyboard.press('Control+z')

        pick_on(used, 'Door')
        expect(use_hint).to_contain_text('drag the picked piece to swing it on its hinge')
        expect(used.locator('#swing-help')).to_have_text('Drag this piece in the 3D view to swing it. It stops at the first piece in its way.')
        for by in [(-200, 0), (200, 0), (0, 150), (0, -150)]:
            use_drag(by)
            if use_joint('hinge'):
                break
        assert use_joint('hinge') > 0, 'dragging the door in Use mode did not swing it'
        used.keyboard.press('Control+z')
        assert use_design() == design

        pick_on(used, 'Shelf')
        change_shelf = f'{USE_ON}change Shelf.'
        length = used.locator('#editor [name=length]')
        expect(length).to_have_attribute('aria-disabled', 'true')
        expect(length).to_have_attribute('title', change_shelf)
        shelf_length = length.input_value()
        use_type(length, '600')
        expect(used.locator('#length-error')).to_have_text(change_shelf)
        expect(length).to_have_attribute('aria-invalid', 'true')
        shelf_name = used.locator('#editor [name=name]')
        use_type(shelf_name, 'Plank')
        expect(used.locator('#name-error')).to_have_text(change_shelf)
        expect(length).to_have_value(shelf_length)
        expect(length).not_to_have_attribute('aria-invalid', 'true')
        expect(used.locator('#length-error')).to_be_empty()
        used.keyboard.press('Escape')
        expect(shelf_name).to_have_value('Shelf')
        expect(shelf_name).not_to_have_attribute('aria-invalid', 'true')
        expect(used.locator('#name-error')).to_be_empty()
        expect(used.locator('#parts li.sel')).to_have_count(1)
        use_type(shelf_name, 'Bottomzz')
        expect(used.locator('#name-error')).to_have_text(change_shelf)
        shelf_x = used.locator('#editor [name=x]')
        shelf_at = shelf_x.input_value()
        use_type(shelf_x, '3/45')
        expect(used.locator('#x-error')).to_have_text(change_shelf)
        expect(shelf_name).to_have_value('Shelf')
        expect(used.locator('#name-error')).to_be_empty()
        used.locator('#editor [name=species]').focus()
        expect(shelf_x).to_have_value(shelf_at)
        expect(shelf_x).not_to_have_attribute('aria-invalid', 'true')
        expect(used.locator('#x-error')).to_be_empty()
        used.keyboard.press('ArrowDown')
        expect(used.locator('#editor-note')).to_have_text(change_shelf)
        expect(used.locator('#editor [name=species]')).to_have_value('pine')
        delete_shelf = f'{USE_ON}delete Shelf.'
        expect(used.locator('#delete')).to_have_attribute('title', delete_shelf)
        use_press('#delete')
        expect(used.locator('#editor-note')).to_have_text(delete_shelf)
        use_canvas.focus()
        used.keyboard.press('Delete')
        expect(used.locator('#editor-note')).to_have_text(delete_shelf)
        used.keyboard.press('ArrowRight')
        expect(used.locator('#editor-note')).to_have_text(f'{USE_ON}move Shelf.')
        used.locator('#editor-note').evaluate(WATCH_NOTE)
        used.keyboard.down('ArrowLeft')
        used.keyboard.down('ArrowLeft')
        used.keyboard.down('ArrowLeft')
        used.keyboard.up('ArrowLeft')
        used.wait_for_timeout(100)
        assert used.evaluate('noteSeen.filter(Boolean).length') == 1, 'a held arrow key said why more than once in Use mode'
        used.keyboard.press('r')
        expect(used.locator('#editor-note')).to_have_text(f'{USE_ON}turn Shelf.')
        expect(used.locator('.move-tools [data-rotate=y]')).to_have_attribute('title', f'{USE_ON}turn Shelf.')
        expect(used.locator('#mode-floor')).to_have_attribute('aria-disabled', 'true')
        use_press('#lock')
        expect(used.locator('#editor-note')).to_have_text(f'{USE_ON}lock Shelf.')
        use_press('#duplicate')
        expect(used.locator('#editor-note')).to_have_text(f'{USE_ON}duplicate Shelf.')
        expect(used.locator('#joint-add-open')).to_have_attribute('aria-disabled', 'true')
        use_press('#joint-add-open')
        expect(used.locator('#editor-note')).to_have_text(f'{USE_ON}add a joint.')
        expect(used.locator('#joint-add')).to_be_hidden()
        add_piece = f'{USE_ON}add a piece.'
        expect(used.locator('#add')).to_have_attribute('title', add_piece)
        use_press('#add')
        expect(used.locator('#parts-note')).to_have_text(add_piece)
        expect(used.locator('#parts li')).to_have_count(8)
        use_press('.row.sel .row-acts .danger')
        expect(used.locator('#parts-note')).to_have_text(delete_shelf)

        use_card = lambda title: used.locator('#joints details.joint').filter(has=used.locator('summary .jn', has_text=title))
        screws_card = use_card('Screws · to Batten left')
        if screws_card.get_attribute('open') is None:
            screws_card.locator('summary').click()
        change_joint = f'{USE_ON}change this joint.'
        screws_count = screws_card.locator('[data-jf=count]')
        screws_were = screws_count.input_value()
        use_type(screws_count, '9')
        expect(screws_card.locator('.joint-error')).to_have_text(change_joint)
        used.keyboard.press('Escape')
        expect(screws_count).to_have_value(screws_were)
        expect(screws_count).not_to_have_attribute('aria-invalid', 'true')
        expect(screws_card.locator('.joint-error')).to_be_empty()
        expect(used.locator('#parts li.sel')).to_have_count(1)
        use_type(screws_count, '9')
        expect(screws_card.locator('.joint-error')).to_have_text(change_joint)
        expect(screws_card.locator('[data-jf-act=suggest]')).to_be_visible()
        screws_card.locator('[data-jf=glued]').focus()
        expect(screws_count).to_have_value(screws_were)
        used.keyboard.press('Space')
        expect(screws_card.locator('.joint-error')).to_have_text(change_joint)
        expect(screws_card.locator('[data-jf=glued]')).not_to_be_checked()
        remove_screws = screws_card.locator('[data-jf-act=remove]')
        expect(remove_screws).to_have_attribute('title', f'{USE_ON}remove this joint.')
        remove_screws.focus()
        used.keyboard.press('Enter')
        expect(screws_card.locator('.joint-error')).to_have_text(f'{USE_ON}remove this joint.')
        use_type(screws_card.locator('[data-jf=count]'), '9')
        suggest_screws = screws_card.locator('[data-jf-act=suggest]')
        expect(suggest_screws).to_be_visible()
        expect(suggest_screws).to_have_attribute('title', change_joint)
        suggest_screws.focus()
        used.keyboard.press('Enter')
        expect(screws_card.locator('.joint-error')).to_have_text(change_joint)
        expect(screws_card.locator('.joint-said')).to_be_empty()
        expect(screws_count).to_have_value(screws_were)
        expect(screws_count).not_to_have_attribute('aria-invalid', 'true')
        assert used.evaluate('woodworkingPlanner.project.joints.length') == 4

        runners_card = use_card('Drawer runners · carries Tray')
        runners_card.locator('summary').click()
        expect(runners_card.locator('[data-jf=length]')).to_have_attribute('aria-disabled', 'true')
        for control in ['input[data-jf=open][type=range]', 'input[data-jf=open]:not([type=range])', '[data-jf-act=open-full]', '[data-jf-act=close]']:
            expect(runners_card.locator(control)).to_be_enabled()
        runners_card.locator('[data-jf-act=open-full]').click()
        assert use_joint('runner') == 300, f'Pull out fully did not work in Use mode: {use_joint("runner")}'
        runners_card.locator('input[data-jf=open]:not([type=range])').fill('120')
        assert use_joint('runner') == 120
        runners_card.locator('input[data-jf=open][type=range]').focus()
        used.keyboard.press('Home')
        assert use_joint('runner') == 0, 'the Pulled out slider did not work in Use mode'
        runners_card.locator('[data-jf-act=open-full]').click()
        runners_card.locator('[data-jf-act=close]').click()
        assert use_joint('runner') == 0
        runners_load = runners_card.locator('[data-jf=load]')
        expect(runners_load).to_have_attribute('aria-disabled', 'true')
        expect(runners_load).to_have_attribute('title', change_joint)
        use_type(runners_load, '100')
        expect(runners_card.locator('.joint-error')).to_have_text(change_joint)
        used.keyboard.press('Escape')
        expect(runners_load).to_have_value('45')
        expect(runners_card.locator('.joint-error')).to_be_empty()

        pick_on(used, 'TSTAK box')
        change_box = f'{USE_ON}change TSTAK box.'
        box_weight = used.locator('#editor [name=weight]')
        expect(box_weight).to_be_visible()
        expect(box_weight).to_have_attribute('aria-disabled', 'true')
        expect(box_weight).to_have_attribute('title', change_box)
        use_type(box_weight, '12')
        expect(used.locator('#weight-error')).to_have_text(change_box)
        used.keyboard.press('Escape')
        expect(box_weight).to_have_value('')
        expect(used.locator('#weight-error')).to_be_empty()
        pick_on(used, 'Shelf')

        used.click('#view-plan')
        change_plan = f'{USE_ON}change the cutting plan.'
        kerf = used.locator('#kerf')
        kerf_was = kerf.input_value()
        use_type(kerf, '5')
        expect(used.locator('#kerf-error')).to_have_text(change_plan)
        used.keyboard.press('Escape')
        expect(kerf).to_have_value(kerf_was)
        expect(used.locator('#kerf-error')).to_be_empty()
        expect(used.locator('#parts li.sel')).to_have_count(1)
        use_type(kerf, '5')
        expect(used.locator('#kerf-error')).to_have_text(change_plan)
        stock_add = used.locator('.stock-add').first
        expect(stock_add).to_have_attribute('title', change_plan)
        stock_add.focus()
        expect(kerf).to_have_value(kerf_was)
        expect(kerf).not_to_have_attribute('aria-invalid', 'true')
        expect(used.locator('#kerf-error')).to_be_empty()
        used.keyboard.press('Enter')
        expect(used.locator('.stock-note').first).to_have_text(change_plan)
        expect(used.locator('.stock-sheet').first).to_be_visible()
        used.locator('.stock-key button').first.click()
        expect(used.locator('#parts li.sel')).to_have_count(1)
        used.click('#view-list')
        expect(used.locator('#cut-rows tr')).not_to_have_count(0)

        for button, to in [('#new-project', 'start a new project'), ('#starter', 'load the example'), ('#open-file', 'open a file')]:
            expect(used.locator(button)).to_have_attribute('title', f'{USE_ON}{to}.')
            use_press(button)
            expect(used.locator('#bar-note')).to_have_text(f'{USE_ON}{to}.')
        use_type(used.locator('#project-name'), 'Renamed')
        used.keyboard.press('Enter')
        expect(used.locator('#bar-note')).to_have_text(f'{USE_ON}rename the project.')
        expect(used.locator('#project-name')).to_have_value('Use rack')
        with used.expect_download() as use_download:
            used.click('#save-file')
        assert use_download.value.suggested_filename == 'use-rack.woodplan.json'
        expect(used.locator('#bar-note')).to_be_empty()
        assert use_design() == design, 'something changed the project in Use mode'
        expect(used.locator('#parts li')).to_have_count(8)
        used.wait_for_timeout(300)
        used.screenshot(path=str(HERE / 'use-1280.png'))

        use.click()
        expect(use).to_have_attribute('aria-pressed', 'false')
        expect(use_view).not_to_have_class(re.compile(r'\busing\b'))
        expect(use_hint).not_to_contain_text('Use mode')
        expect(used.locator('#name-error')).to_be_empty()
        assert use_design() == design, 'turning Use off changed the project'
        pick_on(used, 'Shelf')
        expect(used.locator('#use-note')).to_be_hidden()
        expect(used.locator('#move-help')).to_be_visible()
        for selector in ['#editor [name=length]', '#delete', '#add', '#joint-add-open', '#new-project', '#mode-floor', '.move-tools [data-rotate=y]']:
            expect(used.locator(selector)).not_to_have_attribute('aria-disabled', 'true')
        expect(used.locator('#mode-floor')).to_have_attribute('title', 'Dragging slides the board along the floor (hold Shift to lift instead)')
        expect(used.locator('#lock')).to_have_attribute('title', 'Stop this board from being moved, rotated, resized or deleted')
        pick_on(used, 'Stool')
        used.locator('#editor [name=length]').fill('320')
        assert used.evaluate('woodworkingPlanner.project.parts.find((part) => part.name === "Stool").length') == 320, 'editing did not come back after Use mode'
        used.evaluate('localStorage.clear()')
        used.close()

        for width in (360, 320):
            handy = use_page(width, use='on')
            handy_use = handy.locator('#use')
            expect(handy_use).to_have_attribute('aria-pressed', 'true')
            expect(handy_use).to_be_in_viewport()
            expect(handy.locator('#view-hint')).to_be_visible()
            assert handy.locator('#view-hint').inner_text() == 'Use mode · editing is off', handy.locator('#view-hint').inner_text()
            overlapping = handy.evaluate('''(() => {
                const boxes = [...document.querySelectorAll(".view-tools, .move-tools .tool-group, #view-hint")].map((node) => node.getBoundingClientRect());
                return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length;
            })()''')
            assert overlapping == 0, f'at {width} px the Use toggle, the tools or the Use mode strip overlap'
            assert handy.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px Use mode scrolls sideways'
            pick_on(handy, 'Tray')
            chip_clear = handy.evaluate('document.querySelector("#view-sel").getBoundingClientRect().bottom <= document.querySelector("#view-hint").getBoundingClientRect().top')
            assert chip_clear, f'at {width} px the picked piece’s chip covers the Use mode strip'
            spacing = handy.add_style_tag(content=f'{TEXT_SPACING} .view-hint {{ font-size: 24px !important; }}')
            handy.wait_for_timeout(200)
            fits = handy.evaluate(HINT_FITS)
            assert not fits['clipped'] and fits['height'] > 60, f'at {width} px the Use mode strip is cut off or does not wrap under large spaced text: {fits}'
            assert 0 <= fits['edge'] <= 2 and fits['chipClear'], f'at {width} px the wrapped Use mode strip left the bottom edge or covers the chip: {fits}'
            spacing.evaluate('(node) => node.remove()')
            handy.focus('#add-phone')
            handy.keyboard.press('Enter')
            expect(handy.locator('#parts-note')).to_have_text('Use mode is on. Turn Use off to add a piece.')
            handy.click('.tabs [data-tab=edit]')
            expect(handy.locator('#use-note')).to_be_visible()
            assert handy.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the Edit tab scrolls sideways in Use mode'
            handy.click('#menu-toggle')
            handy.focus('#new-project')
            handy.keyboard.press('Enter')
            bar_note = handy.locator('#bar-note')
            expect(bar_note).to_have_text('Use mode is on. Turn Use off to start a new project.')
            expect(bar_note).to_be_in_viewport()
            covered = handy.evaluate('''(() => {
                const note = document.querySelector("#bar-note").getBoundingClientRect();
                return [...document.querySelectorAll("button, input, select, canvas")].filter((node) => {
                    const box = node.getBoundingClientRect();
                    return node.checkVisibility() && box.width && box.height && note.left < box.right && box.left < note.right && note.top < box.bottom && box.top < note.bottom;
                }).map((node) => node.id || node.textContent.trim() || node.tagName);
            })()''')
            assert not covered, f'at {width} px the refusal under the top bar covers {covered}'
            assert handy.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px a refusal in the top bar scrolls sideways'
            handy.wait_for_timeout(300)
            handy.screenshot(path=str(HERE / f'use-{width}.png'))
            handy.click('.tabs [data-tab=cut]')
            expect(bar_note).to_be_empty()
            assert handy.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the Cut list tab scrolls sideways in Use mode'
            handy_use.tap()
            expect(handy_use).to_have_attribute('aria-pressed', 'false')
            expect(handy.locator('#view-hint')).to_be_hidden()
            assert handy.evaluate('localStorage.getItem("woodworking-planner:use")') == 'off'
            handy.evaluate('localStorage.clear()')
            handy.close()

        paned = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 900})
        paned.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        paned.on('pageerror', lambda e: errors.append(str(e)))
        paned.goto(URL)
        expect(paned.locator('#parts li')).to_have_count(7)
        PANES = {'parts': 'the Parts list', 'edit': 'the edit panel', 'cut': 'the Cut list'}
        pane_toggle = lambda pane: paned.locator(f'.pane-toggle[data-pane={pane}]')
        pane_stored = lambda pane: paned.evaluate(f'localStorage.getItem("woodworking-planner:hide-{pane}")')
        pane_box = lambda selector: paned.evaluate(f'(() => {{ const box = document.querySelector("{selector}").getBoundingClientRect(); return {{ left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height }}; }})()')
        page_overflow = lambda: paned.evaluate('[document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]')
        def pane_canvas():
            paned.wait_for_function('''(() => {
                const canvas = document.querySelector("#viewport canvas"), ratio = canvas.clientWidth / canvas.clientHeight;
                return Math.abs(woodworkingPlanner.drawn().aspect - ratio) < 0.001 && Math.abs(canvas.width / canvas.height - ratio) < 0.01;
            })()''')
            return paned.evaluate('(() => { const canvas = document.querySelector("#viewport canvas"); return { width: canvas.clientWidth, height: canvas.clientHeight }; })()')
        def set_pane(pane, hidden):
            if (pane_toggle(pane).get_attribute('aria-expanded') == 'false') != hidden:
                pane_toggle(pane).click()
            expect(pane_toggle(pane)).to_have_attribute('aria-expanded', 'false' if hidden else 'true')
        for pane, name in PANES.items():
            expect(paned.get_by_role('button', name=f'Hide {name}', exact=True)).to_have_attribute('aria-expanded', 'true')
            expect(pane_toggle(pane)).to_have_attribute('title', f'Hide {name}')
            expect(pane_toggle(pane)).to_be_visible()
            assert pane_stored(pane) is None, f'{pane} has a remembered choice before any was made'
        assert page_overflow() == [0, 0], f'the page scrolls at 1280 with the Hide buttons: {page_overflow()}'
        open_canvas = pane_canvas()

        frames = paned.evaluate('woodworkingPlanner.framesDrawn()')
        pane_toggle('cut').click()
        expect(paned.get_by_role('button', name='Show the Cut list', exact=True)).to_have_attribute('aria-expanded', 'false')
        expect(pane_toggle('cut')).to_have_attribute('title', 'Show the Cut list')
        expect(pane_toggle('cut')).to_be_focused()
        for selector in ['#cut-rows', '#totals', '#hardware-title', '#hardware-empty', '#view-list', '#view-plan']:
            expect(paned.locator(selector)).to_be_hidden()
        expect(paned.locator('#cut-title')).to_be_visible()
        expect(paned.locator('#overall')).to_contain_text('800 wide × 1000 high × 250 deep')
        tall_canvas = pane_canvas()
        assert tall_canvas['width'] == open_canvas['width'] and tall_canvas['height'] - open_canvas['height'] > 250, f'hiding the Cut list did not give the 3D view its height: {open_canvas} -> {tall_canvas}'
        cut_bar, view_box = pane_box('.cut'), pane_box('.view')
        assert cut_bar['height'] <= 40 and abs(cut_bar['bottom'] - 900) < 1 and abs(view_box['bottom'] - cut_bar['top']) < 1, f'the hidden Cut list is not a bar under the 3D view: {cut_bar}'
        paned.wait_for_function(f'woodworkingPlanner.framesDrawn() > {frames}')
        assert pane_stored('cut') == 'on' and pane_stored('parts') is None and pane_stored('edit') is None
        in_cut = paned.evaluate('[...document.querySelectorAll(".cut :is(button, input, select, a[href], [tabindex])")].filter((node) => node.checkVisibility()).map((node) => node.className)')
        assert in_cut == ['pane-toggle'], f'the hidden Cut list still has controls to focus: {in_cut}'
        paned.keyboard.press('Tab')
        assert paned.evaluate('!document.activeElement.closest(".cut")'), 'Tab from the Show button went into the hidden Cut list'
        paned.wait_for_timeout(300)
        paned.screenshot(path=str(HERE / 'pane-cut-hidden-1280.png'))

        set_pane('cut', False)
        expect(paned.locator('#cut-rows')).to_be_visible()
        assert pane_stored('cut') == 'off'
        assert pane_canvas() == open_canvas, 'showing the Cut list again did not give the 3D view its old size back'
        paned.click('#view-plan')
        expect(paned.locator('.stock-key button')).to_have_count(7)
        set_pane('cut', True)
        expect(paned.locator('#plan')).to_be_hidden()
        paned.click('#add')
        expect(paned.locator('#parts li')).to_have_count(8)
        set_pane('cut', False)
        expect(paned.locator('.stock-key button')).to_have_count(8)
        expect(paned.locator('.stock-key button[aria-pressed=true]')).to_have_text(re.compile('Board'))
        paned.click('#view-list')
        expect(paned.locator('#totals')).to_contain_text('8 boards')
        paned.click('#undo')
        expect(paned.locator('#parts li')).to_have_count(7)

        set_pane('cut', True)
        paned.reload()
        expect(paned.locator('#parts li')).to_have_count(7)
        expect(pane_toggle('cut')).to_have_attribute('aria-expanded', 'false')
        expect(pane_toggle('cut')).to_have_text('Show the Cut list')
        expect(paned.locator('#totals')).to_be_hidden()
        expect(paned.locator('#parts li').first).to_be_visible()
        expect(paned.locator('#editor-empty')).to_be_visible()
        assert pane_canvas() == tall_canvas, 'the hidden Cut list was not remembered after a reload'

        pane_toggle('parts').click()
        expect(paned.get_by_role('button', name='Show the Parts list', exact=True)).to_have_attribute('aria-expanded', 'false')
        expect(pane_toggle('parts')).to_be_focused()
        for selector in ['#parts', '#add', '#add-label']:
            expect(paned.locator(selector)).to_be_hidden()
        expect(paned.locator('#parts-title')).to_be_visible()
        rail, rail_button = pane_box('.parts'), pane_box('.pane-toggle[data-pane=parts]')
        assert rail['width'] == 40 and rail['left'] <= rail_button['left'] and rail_button['right'] <= rail['right'], f'the hidden Parts list is not a strip with its button inside: {rail} {rail_button}'
        wide_canvas = pane_canvas()
        assert wide_canvas['width'] - tall_canvas['width'] == 260 and wide_canvas['height'] == tall_canvas['height'], f'hiding the Parts list did not give the 3D view its width: {tall_canvas} -> {wide_canvas}'
        paned.reload()
        expect(paned.locator('#part-count')).to_have_text('7')
        expect(pane_toggle('parts')).to_have_attribute('aria-expanded', 'false')
        expect(pane_toggle('cut')).to_have_attribute('aria-expanded', 'false')
        expect(pane_toggle('edit')).to_have_attribute('aria-expanded', 'true')
        expect(paned.locator('#editor-empty')).to_be_visible()
        assert [pane_stored(pane) for pane in PANES] == ['on', None, 'on']

        back_panel = paned.evaluate('woodworkingPlanner.project.parts[0].id')
        paned.evaluate(f'woodworkingPlanner.select("{back_panel}")')
        expect(paned.locator('#editor')).to_be_visible()
        pane_toggle('edit').click()
        expect(paned.get_by_role('button', name='Show the edit panel', exact=True)).to_have_attribute('aria-expanded', 'false')
        expect(pane_toggle('edit')).to_be_focused()
        for selector in ['#editor', '#editor [name=name]', '#delete']:
            expect(paned.locator(selector)).to_be_hidden()
        expect(paned.locator('#editor-title')).to_be_visible()
        assert pane_box('.inspector')['width'] == 40
        full_canvas = pane_canvas()
        assert full_canvas['width'] - wide_canvas['width'] == 272 and full_canvas['width'] == 1200, f'hiding the edit panel did not give the 3D view its width: {wide_canvas} -> {full_canvas}'
        assert page_overflow() == [0, 0], f'the page scrolls at 1280 with every pane hidden: {page_overflow()}'
        paned.wait_for_timeout(300)
        paned.screenshot(path=str(HERE / 'panes-hidden-1280.png'))

        paned.evaluate('document.activeElement.blur()')
        walked = []
        for _ in range(40):
            paned.keyboard.press('Tab')
            walked.append(paned.evaluate('''(() => {
                const at = document.activeElement;
                return [at.dataset.pane || at.id || at.tagName, at.checkVisibility(), Boolean(at.closest("#parts, .add-shapes, #editor, .table-wrap, #plan, .cut-view"))];
            })()'''))
        lost = [name for name, seen, inside in walked if not seen or inside]
        assert not lost, f'Tab reached hidden content with every pane hidden: {lost}'
        assert {'parts', 'edit', 'cut'} <= {name for name, _, _ in walked}, f'Tab does not reach every Show button: {walked}'

        paned.click('#use')
        expect(paned.locator('#use')).to_have_attribute('aria-pressed', 'true')
        for pane in PANES:
            expect(pane_toggle(pane)).not_to_have_attribute('aria-disabled', 'true')
            expect(pane_toggle(pane)).to_be_enabled()
        paned.focus('#viewport canvas')
        paned.keyboard.press('r')
        turn_refused = 'Use mode is on. Turn Use off to turn Back panel.'
        expect(paned.locator('#bar-note')).to_have_text(turn_refused)
        expect(paned.locator('#bar-note')).to_be_visible()
        set_pane('cut', False)
        expect(paned.locator('#cut-rows')).to_be_visible()
        expect(paned.locator('#bar-note')).to_be_empty()
        set_pane('cut', True)
        expect(paned.locator('#cut-rows')).to_be_hidden()
        assert pane_canvas() == full_canvas, 'hiding the Cut list in Use mode did not give the 3D view its height'
        set_pane('parts', False)
        expect(paned.locator('.row.sel .nm')).to_have_text('Back panel')
        for note in ['#bar-note', '#parts-note', '#editor-note']:
            expect(paned.locator(note)).to_be_empty()
        expect(paned.locator('#use')).to_have_attribute('aria-pressed', 'true')
        paned.focus('#viewport canvas')
        paned.keyboard.press('r')
        expect(paned.locator('#parts-note')).to_have_text(turn_refused)
        expect(paned.locator('#bar-note')).to_be_empty()
        paned.click('#use')
        expect(paned.locator('#use')).to_have_attribute('aria-pressed', 'false')

        for parts_hidden in (False, True):
            for edit_hidden in (False, True):
                for cut_hidden in (False, True):
                    set_pane('parts', parts_hidden)
                    set_pane('edit', edit_hidden)
                    set_pane('cut', cut_hidden)
                    size = pane_canvas()
                    assert size['width'] == 1280 - (40 if parts_hidden else 300) - (40 if edit_hidden else 312), f'the 3D view is {size} with parts {parts_hidden}, edit {edit_hidden}, cut {cut_hidden}'
                    assert page_overflow() == [0, 0], f'the page scrolls at 1280 with parts {parts_hidden}, edit {edit_hidden}, cut {cut_hidden}: {page_overflow()}'
        assert [pane_stored(pane) for pane in PANES] == ['on', 'on', 'on']

        paned.set_viewport_size({'width': 1280, 'height': 500})
        last_part = paned.evaluate('woodworkingPlanner.project.parts.at(-1).id')
        paned.evaluate(f'woodworkingPlanner.select("{last_part}")')
        set_pane('parts', False)
        expect(paned.locator('.row.sel')).to_be_in_viewport(ratio=0.9)
        assert paned.evaluate('document.querySelector("#parts").scrollTop') > 0, 'the Parts list is too short to need scrolling to the picked piece'
        set_pane('edit', False)
        expect(paned.locator('#editor [name=name]')).to_have_value('Top')
        parts_scroll = lambda: paned.evaluate('document.querySelector("#parts").scrollTop')
        paned.evaluate('document.querySelector("#parts").scrollTop = 0')
        set_pane('cut', False)
        expect(paned.locator('#cut-rows')).to_be_visible()
        assert parts_scroll() == 0, f'showing the Cut list scrolled the Parts list to {parts_scroll()}'
        set_pane('edit', True)
        set_pane('edit', False)
        expect(paned.locator('#editor [name=name]')).to_have_value('Top')
        assert parts_scroll() == 0, f'showing the edit panel scrolled the Parts list to {parts_scroll()}'
        set_pane('cut', True)
        paned.set_viewport_size({'width': 360, 'height': 800})
        expect(pane_toggle('cut')).to_be_hidden()
        paned.click('.tabs [data-tab=cut]')
        expect(paned.locator('#cut-rows')).to_be_visible()
        paned.set_viewport_size({'width': 1280, 'height': 900})
        expect(paned.locator('#cut-rows')).to_be_hidden()
        expect(pane_toggle('cut')).to_have_attribute('aria-expanded', 'false')
        paned.evaluate('localStorage.clear()')
        paned.close()

        PHONE_LAYOUT = '''(() => { scrollTo(0, 0); return [".bar", ".view", "#viewport canvas", ".tabs", ".parts", ".inspector", ".cut", ".add-bar"].map((selector) => {
            const box = document.querySelector(selector).getBoundingClientRect();
            return [selector, ...[box.left, box.top, box.width, box.height].map(Math.round)];
        }); })()'''
        for width in (360, 320):
            layouts = []
            for hide in (False, True):
                pocket = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 800}, has_touch=True)
                pocket.on('console', lambda m: m.type == 'error' and errors.append(m.text))
                pocket.on('pageerror', lambda e: errors.append(str(e)))
                pocket.goto(URL)
                if hide:
                    pocket.evaluate('for (const pane of ["parts", "edit", "cut"]) localStorage.setItem(`woodworking-planner:hide-${pane}`, "on")')
                    pocket.reload()
                    expect(pocket.locator('main')).to_have_class(re.compile(r'(?=.*\bhide-parts\b)(?=.*\bhide-edit\b)(?=.*\bhide-cut\b)'))
                expect(pocket.locator('#parts li')).to_have_count(7)
                expect(pocket.locator('.pane-toggle:visible')).to_have_count(0)
                seen = {}
                for tab, shown in [('parts', '#parts li >> nth=0'), ('edit', '#editor-empty'), ('cut', '#cut-rows')]:
                    pocket.click(f'.tabs [data-tab={tab}]')
                    expect(pocket.locator(shown)).to_be_visible()
                    assert pocket.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px the {tab} tab scrolls sideways with panes hidden: {hide}'
                    seen[tab] = pocket.evaluate(PHONE_LAYOUT)
                expect(pocket.locator('#view-list')).to_be_visible()
                expect(pocket.locator('#totals')).to_contain_text('7 boards')
                pocket.click('#view-plan')
                expect(pocket.locator('.stock-key button')).to_have_count(7)
                layouts.append(seen)
                pocket.evaluate('woodworkingPlanner.select(woodworkingPlanner.project.parts[0].id)')
                pocket.locator('#use').tap()
                pocket.focus('.move-tools [data-rotate=y]')
                pocket.keyboard.press('Enter')
                expect(pocket.locator('#bar-note')).to_have_text('Use mode is on. Turn Use off to turn Back panel.')
                assert pocket.evaluate('document.documentElement.scrollWidth') <= width, f'at {width} px a refusal on the Cut list tab scrolls sideways'
                pocket.evaluate('localStorage.clear()')
                pocket.close()
            assert layouts[0] == layouts[1], f'at {width} px panes hidden on a computer change the phone layout: {layouts}'

        next_look = '''(id) => {
            const button = document.getElementById(id);
            let node = button, background = 'rgba(0, 0, 0, 0)';
            while (node && background === 'rgba(0, 0, 0, 0)') {
                background = getComputedStyle(node).backgroundColor;
                node = node.parentElement;
            }
            const probe = document.body.appendChild(document.createElement('i'));
            probe.style.color = 'var(--accent)';
            const accent = getComputedStyle(probe).color;
            probe.remove();
            return { color: getComputedStyle(button).color, background, accent };
        }'''
        guide = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 800})
        guide.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        guide.on('pageerror', lambda e: errors.append(str(e)))
        guide.goto(URL)
        expect(guide.locator('#parts li')).to_have_count(7)
        guide.click('#build')
        expect(guide.locator('#steps li')).to_have_count(3)
        expect(guide.locator('#step-lines li')).to_have_text('Place Back panel. It is not joined to anything yet: join it to the pieces it touches in the edit panel, and this step says how.')
        guide.click('#build')
        guide.evaluate('''async () => {
            const { joinParts } = await import('./src/joints.js');
            const { serialize } = await import('./src/project.js');
            let project = woodworkingPlanner.project;
            const named = (name) => project.parts.filter((part) => part.name === name);
            const [left, right] = named('Side');
            const pairs = [['screws', left, 'Bottom'], ['screws', left, 'Top'], ['screws', right, 'Bottom'], ['screws', right, 'Top'], ['nails', named('Back panel')[0], left], ['nails', named('Back panel')[0], right]];
            for (const shelf of named('Shelf')) pairs.push(['shelfPins', shelf, left], ['shelfPins', shelf, right]);
            for (const [kind, piece, other] of pairs) {
                const to = typeof other === 'string' ? named(other)[0] : other;
                const result = joinParts(project, kind, piece.id, to.id);
                if (result.error) throw new Error(`${kind} ${piece.name} to ${to.name}: ${result.error}`);
                project = result.project;
            }
            localStorage.setItem('woodworking-planner:project', serialize(project));
        }''')
        guide.reload()
        expect(guide.locator('#parts li')).to_have_count(7)
        guide.click('#build')
        expect(guide.locator('#build')).to_have_attribute('aria-pressed', 'true')
        expect(guide.locator('.view')).to_have_class(re.compile(r'\bbuilding\b'))
        expect(guide.locator('#parts')).to_be_hidden()
        expect(guide.locator('#editor-empty')).to_be_hidden()
        expect(guide.locator('#parts-name')).to_have_text('Steps')
        count = guide.locator('#steps li').count()
        assert count >= 3, f'the example bookshelf has only {count} build steps'
        expect(guide.locator('#part-count')).to_have_text(str(count))
        expect(guide.locator('#editor-title')).to_have_text(f'Step 1 of {count}')
        expect(guide.locator('#step-prev')).to_have_attribute('aria-disabled', 'true')
        expect(guide.locator('#steps li >> nth=0')).to_contain_text('Prepare the pieces')
        expect(guide.locator('#steps li >> nth=0 >> .step-sub')).to_have_text('Before assembly · 8 holes')
        expect(guide.locator('#step-lines li')).to_have_text('Drill these while the pieces lie flat.')
        expect(guide.locator('.prep-say')).to_have_text(re.compile(r'^Drill 4 shelf pin holes ⌀5 mm, 8 mm deep, in the inside face of '))
        expect(guide.locator('#step-tools li')).to_have_text(['Drill/driver', 'Drill bit ⌀5 mm with a depth stop at 8 mm'])
        for hidden in ['#step-pieces-title', '#step-pieces-none', '#step-hardware-title', '#step-hardware-none', '.step-pieces', '.step-hardware']:
            expect(guide.locator(hidden)).to_be_hidden()
        prepared = guide.evaluate('woodworkingPlanner.drawn()')
        assert len(prepared['pieces']) == 2 and all(piece['fresh'] for piece in prepared['pieces']), f'the preparation step does not show the two sides it drills: {prepared}'
        assert [piece['type'] for piece in prepared['hardware']] == ['hole'] * 8, f'the preparation step does not show its holes, or shows hardware: {prepared}'
        guide.click('#step-next')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 2 of {count}')
        expect(guide.locator('#step-prep')).to_be_hidden()
        expect(guide.locator('#step-lines li >> nth=0')).to_have_text(re.compile(r'^Lay .+ on a flat, clean surface\.$'))
        first = guide.evaluate('woodworkingPlanner.drawn().pieces')
        assert len(first) == 1 and first[0]['fresh'], f'the first assembly step does not show only its one highlighted piece: {first}'
        guide.click('#step-next')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 3 of {count}')
        second = guide.evaluate('woodworkingPlanner.drawn().pieces')
        assert any(piece['earlier'] for piece in second) and any(piece['fresh'] for piece in second), f'step 3 does not dim step 2 and highlight its new pieces: {second}'
        expect(guide.locator('#step-hardware-rows tr').first).to_be_visible()
        expect(guide.locator('#step-tools li').first).to_be_visible()
        guide.focus('#viewport canvas')
        guide.keyboard.press('End')
        expect(guide.locator('#editor-title')).to_have_text(f'Step {count} of {count}')
        expect(guide.locator('#step-next')).to_have_attribute('aria-disabled', 'true')
        assert len(guide.evaluate('woodworkingPlanner.drawn().pieces')) == 7, 'the last step does not show the whole bookshelf'
        off_next = guide.evaluate(next_look, 'step-next')
        assert off_next['color'] != off_next['background'] and off_next['background'] != off_next['accent'], f'Next on the last step is unreadable or still looks live: {off_next}'
        guide.keyboard.press('ArrowLeft')
        expect(guide.locator('#editor-title')).to_have_text(f'Step {count - 1} of {count}')
        guide.keyboard.press('Home')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 1 of {count}')
        on_current_step = "document.activeElement.closest('#steps li.sel') !== null"
        guide.focus('#steps li >> nth=1 >> button')
        guide.keyboard.press('Enter')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 2 of {count}')
        assert guide.evaluate(on_current_step), 'Enter on a step row drops focus to the page'
        guide.keyboard.press('ArrowRight')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 3 of {count}')
        assert guide.evaluate(on_current_step), 'an arrow key in the step list drops focus to the page'
        guide.focus('#step-next')
        for _ in range(count - 3):
            guide.keyboard.press('Enter')
        expect(guide.locator('#editor-title')).to_have_text(f'Step {count} of {count}')
        expect(guide.locator('#step-next')).to_have_attribute('aria-disabled', 'true')
        assert guide.evaluate("document.activeElement.id") == 'step-next', 'Next loses focus on the last step'
        guide.keyboard.press('Enter')
        expect(guide.locator('#editor-title')).to_have_text(f'Step {count} of {count}')
        guide.focus('#step-prev')
        for _ in range(count - 1):
            guide.keyboard.press('Enter')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 1 of {count}')
        assert guide.evaluate("document.activeElement.id") == 'step-prev', 'Prev loses focus on the first step'
        all_cards = '''() => [...document.querySelectorAll('#steps li button')].map((button) => {
            button.click();
            return document.getElementById('step-card').innerText;
        })'''
        in_mm = guide.evaluate(all_cards)
        guide.select_option('#units', 'in16')
        expect(guide.locator('#build')).to_have_attribute('aria-pressed', 'true')
        switched = guide.evaluate(all_cards)
        guide.reload()
        guide.click('#build')
        fresh = guide.evaluate(all_cards)
        assert switched != in_mm and switched == fresh, f'build steps keep the old units after switching to inches: {switched} against {fresh}'
        guide.select_option('#units', 'mm')
        guide.click('#steps li >> nth=2 >> button')
        expect(guide.locator('#editor-title')).to_have_text(f'Step 3 of {count}')
        expect(guide.locator('#build-reset')).to_be_hidden()
        moving = guide.locator('#step-piece-rows tr >> nth=0 >> td >> nth=0').inner_text().split('\n')[0]
        expect(guide.locator('#step-piece-rows button[data-move="-1"] >> nth=0')).to_be_enabled()
        guide.locator('#step-piece-rows button[data-move="1"] >> nth=0').click()
        expect(guide.locator('#editor-title')).to_have_text(f'Step 4 of {count}')
        expect(guide.locator('#view-note')).to_have_text(f'{moving} is now in step 4 of {count}.')
        assert guide.evaluate('document.activeElement.dataset.move') == '1', 'focus does not follow the moved piece'
        expect(guide.locator('#build-reset')).to_be_visible()
        assert len(guide.evaluate('JSON.parse(localStorage.getItem("woodworking-planner:project")).buildMoves')) == 1
        guide.keyboard.press('Control+z')
        expect(guide.locator('#build-reset')).to_be_hidden()
        guide.keyboard.press('Control+Shift+z')
        expect(guide.locator('#build-reset')).to_be_visible()
        guide.click('#build-reset')
        expect(guide.locator('#build-reset')).to_be_hidden()
        assert 'buildMoves' not in guide.evaluate('JSON.parse(localStorage.getItem("woodworking-planner:project"))')
        guide.click('#steps li >> nth=1 >> button')
        lone = guide.locator('#step-piece-rows button[data-move="1"] >> nth=0').get_attribute('data-piece')
        guide.locator('#step-piece-rows button[data-move="1"] >> nth=0').click()
        expect(guide.locator('#steps li')).to_have_count(count - 1)
        expect(guide.locator('#editor-title')).to_have_text(f'Step 2 of {count - 1}')
        earlier = guide.locator('#step-piece-rows button[data-move="-1"]')
        joined = guide.evaluate('(id) => [...document.querySelectorAll(\'#step-piece-rows button[data-move="-1"]\')].map((button) => [button.dataset.piece === id, button.disabled])', lone)
        assert joined.count([True, False]) == 1 and all(off for own, off in joined if not own), f'Earlier step in the first visible step does not match the steps on screen: {joined}'
        earlier.and_(guide.locator(f'[data-piece="{lone}"]')).click()
        expect(guide.locator('#steps li')).to_have_count(count)
        expect(guide.locator('#editor-title')).to_have_text(f'Step 2 of {count}')
        expect(guide.locator('#build-reset')).to_be_hidden()
        guide.evaluate('''async (id) => {
            const { serialize } = await import('./src/project.js');
            localStorage.setItem('woodworking-planner:project', serialize({ ...woodworkingPlanner.project, buildMoves: { [id]: -1 } }));
        }''', lone)
        guide.reload()
        guide.click('#build')
        assert len(guide.evaluate('JSON.parse(localStorage.getItem("woodworking-planner:project")).buildMoves')) == 1
        expect(guide.locator('#steps li')).to_have_count(count)
        expect(guide.locator('#build-reset')).to_be_hidden()
        guide.focus('#step-prev')
        guide.click('#steps li >> nth=0 >> button')
        guide.focus('#step-prev')
        guide.keyboard.press('Enter')
        expect(guide.locator('#view-note')).to_have_text('This is the first step.')
        guide.click(f'#steps li >> nth={count - 1} >> button')
        expect(guide.locator('#steps li.sel')).to_have_count(1)
        expect(guide.locator(f'#steps li >> nth={count - 1}')).to_have_class(re.compile(r'\bsel\b'))
        guide.focus('#new-project')
        guide.keyboard.press('Enter')
        expect(guide.locator('#bar-note')).to_have_text('Build mode is on. Turn Build off to start a new project.')
        expect(guide.locator('#parts li')).to_have_count(7)
        guide.click('#use')
        expect(guide.locator('#build')).to_have_attribute('aria-pressed', 'false')
        expect(guide.locator('#use')).to_have_attribute('aria-pressed', 'true')
        guide.click('#build')
        expect(guide.locator('#use')).to_have_attribute('aria-pressed', 'false')
        guide.focus('#viewport canvas')
        guide.keyboard.press('b')
        expect(guide.locator('#build')).to_have_attribute('aria-pressed', 'false')
        expect(guide.locator('#parts-name')).to_have_text('Parts')
        expect(guide.locator('#editor-title')).to_have_text('Selected piece')
        expect(guide.locator('#parts')).to_be_visible()
        assert len(guide.evaluate('woodworkingPlanner.drawn().pieces')) == 7
        guide.focus('#parts li >> nth=2 >> .row-main')
        guide.keyboard.press('b')
        expect(guide.locator('#build')).to_have_attribute('aria-pressed', 'true')
        assert guide.evaluate(on_current_step), 'B on a Parts row hides the row and drops focus to the page'
        guide.keyboard.press('b')
        expect(guide.locator('#build')).to_have_attribute('aria-pressed', 'false')
        assert guide.evaluate("document.activeElement !== document.body && document.activeElement.checkVisibility()"), 'B in the step list hides the list and drops focus to the page'
        guide.close()

        booklet = browser.new_page(locale='en-GB', viewport={'width': 1280, 'height': 800})
        booklet.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        booklet.on('pageerror', lambda e: errors.append(str(e)))
        booklet.goto(URL)
        booklet.evaluate('() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; }')
        expect(booklet.locator('#build-print')).to_be_hidden()
        booklet.click('#build')
        steps = booklet.locator('#steps li').count()
        booklet.emulate_media(media='print')
        assert booklet.evaluate('getComputedStyle(document.querySelector("main")).display') != 'none', 'a plain print with no booklet shown hides the app'
        assert booklet.evaluate('getComputedStyle(document.querySelector("#booklet")).display') == 'none', 'an empty booklet shows in a plain print'
        booklet.emulate_media(media='screen')
        booklet.click('#build-print')
        booklet.wait_for_function('window.printed === 1')
        expect(booklet.locator('#booklet .sheet')).to_have_count(steps + 1)
        expect(booklet.locator('#booklet .cover h1')).to_have_text('Small bookshelf')
        expect(booklet.locator('#booklet .cover')).to_contain_text(f'Build guide · {steps} steps')
        expect(booklet.locator('#booklet .step')).to_have_count(steps)
        expect(booklet.locator('#booklet .step >> nth=0 >> footer')).to_have_text(f'Small bookshelf · Step 1 of {steps}')
        expect(booklet.locator('#booklet .step h2')).to_have_count(steps)
        expect(booklet.locator('#booklet .step >> nth=0 >> h2.big')).to_have_text('Step 1')
        assert booklet.locator('#booklet .step h3').count() > 0, 'the step sections are not headings under the step'
        sizes = booklet.evaluate('[...document.querySelectorAll("#booklet img.shot")].map((image) => [image.naturalWidth, image.naturalHeight])')
        assert sizes == [[1600, 1000]] * (steps + 1), f'the booklet pictures are not all drawn: {sizes}'
        assert booklet.evaluate('document.querySelector("#page-size").textContent') == '@page { size: A4 portrait; margin: 12mm; }'
        booklet.emulate_media(media='print')
        assert booklet.evaluate('getComputedStyle(document.querySelector("main")).display') == 'none', 'the app shows through the printed booklet'
        assert booklet.evaluate('getComputedStyle(document.querySelector("#booklet")).display') == 'block', 'the booklet is not printed'
        expect(booklet.get_by_role('heading', level=2, name='Step 1', exact=True)).to_be_visible()
        assert booklet.evaluate('parseFloat(getComputedStyle(document.querySelector("#booklet .step h2.big")).fontSize)') > 30, 'the printed step number is no longer big'
        assert booklet.evaluate('document.querySelector("#booklet .step h2.big .vh").getBoundingClientRect().width') <= 1, 'the printed step number shows the word Step'
        booklet.emulate_media(media='screen')
        booklet.evaluate('window.dispatchEvent(new Event("afterprint"))')
        expect(booklet.locator('#booklet')).to_be_hidden()
        expect(booklet.locator('#booklet .sheet')).to_have_count(0)
        assert booklet.evaluate('document.querySelector("#page-size").textContent') == '', 'the booklet paper size stays for later prints'
        expect(booklet.locator('#editor-title')).to_have_text(f'Step 1 of {steps}')
        assert len(booklet.evaluate('woodworkingPlanner.drawn().pieces')) >= 1, 'the 3D view is empty after printing'
        booklet.select_option('#units', 'in16')
        booklet.click('#build-print')
        booklet.wait_for_function('window.printed === 2')
        assert booklet.evaluate('document.querySelector("#page-size").textContent') == '@page { size: letter portrait; margin: 12mm; }'
        booklet.evaluate('window.dispatchEvent(new Event("afterprint"))')

        booklet.evaluate('''() => {
            window.keptToDataURL = HTMLCanvasElement.prototype.toDataURL;
            HTMLCanvasElement.prototype.toDataURL = () => { throw new Error('no picture'); };
        }''')
        booklet.click('#build-print')
        expect(booklet.locator('#print-error')).to_have_text('The pictures could not be drawn, so nothing was printed. Reload the page and try again.')
        expect(booklet.locator('#print-error')).to_be_visible()
        expect(booklet.locator('#booklet')).to_be_hidden()
        assert booklet.evaluate('window.printed') == 2, 'a booklet whose pictures failed is printed anyway'
        booklet.evaluate('() => { HTMLCanvasElement.prototype.toDataURL = window.keptToDataURL; }')

        booklet.evaluate('''async () => {
            const { makePart, legacyPose } = await import('./src/model.js');
            const { joinParts } = await import('./src/joints.js');
            const { serialize } = await import('./src/project.js');
            const left = makePart({ name: 'Side', length: 900, width: 300, thickness: 18, pose: legacyPose('yzx') });
            const block = makePart({ name: 'Hidden block', length: 60, width: 60, thickness: 30, pose: legacyPose('yzx'), x: -30, y: 300, z: 100 });
            const slats = Array.from({ length: 15 }, (_, i) => makePart({ name: `Slat ${i + 1}`, length: 300, width: 30, thickness: 12, pose: legacyPose('zyx'), x: 18, y: 10 + i * 40 }));
            const shelf = makePart({ name: 'Shelf', length: 400, width: 300, thickness: 18, pose: legacyPose('xzy'), x: 18, y: 700 });
            let project = { name: 'Hidden', parts: [left, block, shelf, ...slats], joints: [] };
            for (const piece of [block, ...slats]) {
                const result = joinParts(project, 'screws', piece.id, left.id);
                if (result.error) throw new Error(result.error);
                project = result.project;
            }
            project = joinParts(project, 'shelfPins', shelf.id, left.id).project;
            localStorage.setItem('woodworking-planner:project', serialize(project));
        }''')
        booklet.reload()
        booklet.select_option('#units', 'mm')
        booklet.evaluate('() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; }')
        booklet.click('#build')
        before = booklet.evaluate('woodworkingPlanner.drawn()')
        booklet.click('#build-print')
        booklet.wait_for_function('window.printed === 1')
        assert booklet.evaluate('woodworkingPlanner.drawn()') == before, 'drawing the booklet changes the 3D view'
        captions = booklet.evaluate('[...document.querySelectorAll("#booklet .step")].map((sheet) => [sheet.querySelector(".step-head").innerText.includes("Hidden block"), sheet.querySelector("figcaption")?.textContent ?? null])')
        assert [True, 'Seen from the left'] in captions, f'a piece hidden behind the side is not shown from its own side: {captions}'
        assert [False, None] in captions, f'steps in plain sight are not drawn from the usual corner: {captions}'
        heights = booklet.evaluate('[...document.querySelectorAll("#booklet .step .shot")].map((image) => image.style.maxHeight)')
        assert booklet.evaluate('[...document.querySelectorAll("#booklet .cover .cell-note")].map((note) => [note.textContent.includes("shorter than drawn"), getComputedStyle(note).whiteSpace])') == [[False, 'normal'], [True, 'normal']], 'a note in the printed cut list does not wrap'
        assert any(heights), f'a step with 15 pieces does not shrink its picture: {heights}'
        booklet.emulate_media(media='print')
        pages = len(re.findall(rb'/Type\s*/Page\b', booklet.pdf(prefer_css_page_size=True)))
        booklet.emulate_media(media='screen')
        assert pages == len(heights) + 1, f'{pages} pages for the cover and {len(heights)} steps: a step runs onto a second page'

        def print_design(units, design, *args):
            booklet.evaluate('''async ([design, args]) => {
                const { makePart, legacyPose } = await import('./src/model.js');
                const { joinParts } = await import('./src/joints.js');
                const { serialize } = await import('./src/project.js');
                const { parts, buildMoves } = (0, eval)(design)({ makePart, legacyPose }, ...args);
                let project = { name: 'Printed', parts, joints: [] };
                for (const piece of parts.slice(1)) {
                    const result = joinParts(project, 'screws', piece.id, parts[0].id);
                    if (result.error) throw new Error(result.error);
                    project = result.project;
                }
                localStorage.setItem('woodworking-planner:project', serialize({ ...project, ...(buildMoves && { buildMoves }) }));
            }''', [design, args])
            booklet.reload()
            booklet.select_option('#units', units)
            booklet.evaluate('() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; }')
            booklet.click('#build')
            booklet.click('#build-print')
            booklet.wait_for_function('window.printed === 1')

        slatted_side = '''({ makePart, legacyPose }, count) => ({ parts: [
            makePart({ name: 'Side', length: 900, width: 300, thickness: 18, pose: legacyPose('yzx') }),
            ...Array.from({ length: count }, (_, i) => makePart({ name: 'Slat', length: 300, width: 30, thickness: 12, pose: legacyPose('zyx'), x: 18, y: 10 + i * 40 })),
        ] })'''
        for units, count in [('mm', 12), ('mm', 14), ('mm', 15), ('in16', 9), ('in16', 11), ('in16', 15)]:
            print_design(units, slatted_side, count)
            slatted = booklet.locator('#booklet .step').last
            expect(slatted.locator('.step-head li')).to_have_count(1)
            expect(slatted.locator('.step-head li')).to_contain_text(f'Screw the {count} Slat pieces to Side with')
            expect(slatted.locator('.step-head li')).to_contain_text('from the right through each of them into Side.')
            expect(slatted.locator('.counted-from')).to_have_text('Counted from the bottom')
            assert slatted.locator('tbody td:nth-child(2)').all_inner_texts()[:count] == [f'Slat ({i + 1} of {count})' for i in range(count)], 'the printed rows do not give the short places'
            expect(booklet.locator('#booklet .step').first.locator('.counted-from')).to_have_count(0)
            table_text = slatted.evaluate('(sheet) => parseFloat(getComputedStyle(sheet.querySelector("td:nth-child(2)")).fontSize)')
            assert table_text >= 12, f'the printed table text is {table_text}px, under 9pt'
            booklet.locator('#steps button').last.click()
            expect(booklet.locator('#step-piece-rows tr').first).to_contain_text(f'Slat (1 of {count} from the bottom)')
            sheets = booklet.locator('#booklet .sheet').count()
            booklet.emulate_media(media='print')
            pages = len(re.findall(rb'/Type\s*/Page\b', booklet.pdf(prefer_css_page_size=True)))
            booklet.emulate_media(media='screen')
            assert pages == sheets, f'{pages} pages for {sheets} sheets: a step with {count} pieces of one name runs onto a second page in {units}'

        print_design('mm', '''({ makePart, legacyPose }) => {
            const block = makePart({ name: 'Hidden block', length: 100, width: 60, thickness: 30, pose: legacyPose('yzx'), x: -30, y: 800, z: 100 });
            return { parts: [
                makePart({ name: 'Side', length: 900, width: 300, thickness: 18, pose: legacyPose('yzx') }),
                block,
                ...Array.from({ length: 3 }, (_, i) => makePart({ name: `Slat ${i + 1}`, length: 300, width: 30, thickness: 12, pose: legacyPose('zyx'), x: 18, y: 10 + i * 40 })),
            ], buildMoves: { [block.id]: -5 } };
        }''')
        seen_from = booklet.evaluate('[...document.querySelectorAll("#booklet .step")].map((sheet) => [sheet.querySelector(".shot").alt, sheet.querySelector("figcaption")?.textContent ?? null])')
        assert seen_from[0] == ['Step 1: Side, Hidden block', 'Seen from the left'], f'a new piece behind another new piece of its step is not shown from its own side: {seen_from}'
        long_names = '''({ makePart, legacyPose }, count) => {
            const post = (i) => makePart({ name: `Neck clamp ${i % 2 ? 'left' : 'right'} upper post number ${i + 1}`, length: 60, width: 40, thickness: 30, pose: legacyPose('yzx'), x: -30, y: 20 + i * 70, z: 100 });
            const posts = Array.from({ length: count }, (_, i) => post(i));
            const ledge = makePart({ name: 'Ledge over the first post', length: 300, width: 40, thickness: 18, pose: legacyPose('zyx'), x: 18, y: 30 });
            return { parts: [makePart({ name: 'Side', length: 900, width: 300, thickness: 18, pose: legacyPose('yzx') }), ...posts, ledge], buildMoves: { [ledge.id]: -5 } };
        }'''
        print_design('mm', long_names, 10)
        heads = booklet.locator('#booklet .step .step-head')
        assert heads.filter(has_text='from the right through Side.').count() > 0, 'the printed steps do not say which side the screws go in from'
        covering = 'Ledge over the first post is in the way of these screws. Fit them before Ledge over the first post.'
        expect(heads.locator('li', has_text=covering)).to_have_count(1)
        printed = booklet.evaluate('[...document.querySelectorAll("#booklet .step")].map((sheet) => [...sheet.querySelectorAll(".step-head li")].map((line) => line.textContent))')
        sheets = booklet.locator('#booklet .sheet').count()
        booklet.emulate_media(media='print')
        pages = len(re.findall(rb'/Type\s*/Page\b', booklet.pdf(prefer_css_page_size=True)))
        booklet.emulate_media(media='screen')
        assert pages == sheets, f'{pages} pages for {sheets} sheets: long screw sentences run a step onto a second page'
        cards = booklet.evaluate('''() => [...document.querySelectorAll('#steps li button')].map((button) => {
            button.click();
            return [...document.querySelectorAll('#step-lines li')].map((line) => line.textContent);
        })''')
        assert cards == printed, f'the step cards and the booklet say different things: {cards} against {printed}'
        booklet.click('#build-reset')
        expect(booklet.locator('#steps li').last).to_contain_text('Ledge over the first post')
        assert covering not in ' '.join(booklet.evaluate('''() => [...document.querySelectorAll('#steps li button')].map((button) => {
            button.click();
            return document.getElementById('step-lines').innerText;
        })''')), 'the worked-out order still covers the screws'
        booklet.evaluate('localStorage.clear()')
        booklet.close()

        make_prepared = '''async ([kind, inches]) => {
            const { makePart, legacyPose } = await import('./src/model.js');
            const { joinParts } = await import('./src/joints.js');
            const { serialize } = await import('./src/project.js');
            const size = (mm, inch) => (inches ? Math.round(inch * 25.4 * 1e5) / 1e5 : mm);
            const parts = [], pairs = [];
            const add = (fields) => parts[parts.push(makePart(fields)) - 1];
            const sheet = size(18, 0.75);
            if (kind === 'table') {
                const [high, leg, rail, thick] = [size(720, 28), size(45, 1.75), size(90, 3.5), size(22, 0.875)];
                const [wide, deep, inset] = [size(1000, 40), size(600, 24), size(10, 0.375)];
                const legs = [[0, 0], [wide - leg, 0], [0, deep - leg], [wide - leg, deep - leg]].map(([x, z]) => add({ name: 'Leg', length: high, width: leg, thickness: leg, pose: legacyPose('yzx'), x, z }));
                const long = (name, z) => add({ name, length: wide - 2 * leg, width: rail, thickness: thick, pose: legacyPose('xyz'), x: leg, y: high - rail, z });
                const short = (name, x) => add({ name, length: deep - 2 * leg, width: rail, thickness: thick, pose: legacyPose('zyx'), x, y: high - rail, z: leg });
                const rails = [[long('Rail back', inset), 0, 1], [long('Rail front', deep - inset - thick), 2, 3], [short('Rail left', inset), 0, 2], [short('Rail right', wide - inset - thick), 1, 3]];
                for (const [piece, a, b] of rails) pairs.push(['tenon', piece, legs[a]], ['tenon', piece, legs[b]]);
            } else if (kind === 'divider') {
                const [high, long, deep, narrow] = [size(1600, 63), size(510, 20), size(340, 13.5), size(200, 8)];
                const uprights = ['Left', 'Divider', 'Right'].map((name, i) => add({ name, length: high, width: deep, thickness: sheet, pose: legacyPose('yzx'), x: i * (long + sheet) }));
                const board = (name, bay, y, width, z = 0) => ['shelfPins', add({ name, length: long, width, thickness: sheet, pose: legacyPose('xzy'), x: sheet + bay * (long + sheet), y, z }), bay];
                const boards = [board('Deep shelf', 0, size(400, 16), deep), board('Back shelf', 0, size(720, 28.5), narrow), board('Front shelf', 1, size(400, 16), narrow, deep - narrow), board('Top shelf', 1, size(1000, 41), deep)];
                for (const [joint, piece, bay] of boards) pairs.push([joint, piece, uprights[bay]], [joint, piece, uprights[bay + 1]]);
            } else {
                const [high, wide, deep] = kind === 'shelf' ? [size(1600, 63), size(546, 21.5), size(340, 13.5)] : [size(800, 32), size(600, 24), size(300, 12)];
                const sides = [['Side left', 0], ['Side right', wide - sheet]].map(([name, x]) => add({ name, length: high, width: deep, thickness: sheet, pose: legacyPose('yzx'), x }));
                const board = (name, y) => add({ name, length: wide - 2 * sheet, width: deep, thickness: sheet, pose: legacyPose('xzy'), x: sheet, y });
                const boards = kind === 'shelf'
                    ? [352, 576, 800, 1024, 1248].map((y, i) => ['shelfPins', board(`Shelf ${i + 1}`, size(y, 14 + i * 8.75))])
                    : [['dado', board('Bottom', 0)], ['dowels', board('Top', high - sheet)], ['shelfPins', board('Shelf 1', size(250, 10))], ['shelfPins', board('Shelf 2', size(450, 18))], ['pocketScrews', board('Shelf 3', size(610, 24))]];
                for (const [joint, piece] of boards) for (const side of sides) pairs.push([joint, piece, side]);
            }
            let project = { name: 'Prepared', parts, joints: [] };
            for (const [joint, piece, to] of pairs) {
                const result = joinParts(project, joint, piece.id, to.id);
                if (result.error) throw new Error(result.error);
                project = result.project;
            }
            if (kind === 'shelf' || kind === 'divider') project = { ...project, joints: project.joints.map((joint) => ({ ...joint, holesAbove: kind === 'shelf' ? 6 : 8 })) };
            localStorage.setItem('woodworking-planner:project', serialize(project));
        }'''
        drawing_faults = '''() => {
            const faults = [];
            for (const svg of document.querySelectorAll('#step-prep svg, #booklet svg.face-drawing')) {
                const box = svg.getBoundingClientRect(), room = svg.parentElement.getBoundingClientRect();
                if (box.width > room.width + 1) faults.push(`a drawing ${box.width} wide in ${room.width}`);
                const texts = [...svg.querySelectorAll('text')].map((text) => [text.textContent, text.getBoundingClientRect()]);
                for (const [said, at] of texts) if (at.left < box.left - 1 || at.right > box.right + 1 || at.top < box.top - 1 || at.bottom > box.bottom + 1) faults.push(`${said} sticks out of its drawing`);
                texts.forEach(([said, a], i) => texts.slice(i + 1).forEach(([other, b]) => {
                    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 3 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3) faults.push(`${said} runs into ${other}`);
                }));
                for (const text of svg.querySelectorAll('text')) if (parseFloat(getComputedStyle(text).fontSize) < 11) faults.push(`${text.textContent} is under 11 px`);
            }
            return faults;
        }'''
        entries = {'shelf': 1, 'cabinet': 3, 'table': 6, 'divider': 2}
        for units in ['mm', 'in16']:
            for kind in entries:
                for width, scheme in [(1280, 'light'), (360, 'dark'), (1280, 'dark'), (360, 'light')]:
                    prep = browser.new_page(locale='en-GB', viewport={'width': width, 'height': 800}, color_scheme=scheme)
                    prep.on('console', lambda m: m.type == 'error' and errors.append(m.text))
                    prep.on('pageerror', lambda e: errors.append(str(e)))
                    prep.goto(URL)
                    prep.evaluate(make_prepared, [kind, units != 'mm'])
                    prep.evaluate('(units) => localStorage.setItem("woodworking-planner:units", units)', units)
                    prep.reload()
                    prep.evaluate('document.getElementById("build").click()')
                    if width == 360:
                        prep.click('.tabs [data-tab=edit]')
                    where = f'{kind} in {units} at {width} px, {scheme}'
                    expect(prep.locator('#step-prep .prep-entry svg')).to_have_count(entries[kind])
                    if kind == 'divider':
                        expect(prep.locator('#step-prep figcaption')).to_have_text([
                            re.compile(r'^Left, inside face\. The left face of Divider is its mirror image\.'),
                            re.compile(r'^Divider, right face\. The inside face of Right is its mirror image\.')])
                    faults = prep.evaluate(drawing_faults)
                    assert not faults, f'{where}: {faults}'
                    assert prep.evaluate('document.documentElement.scrollWidth') <= width, f'{where}: the preparation step scrolls sideways'
                    hole = prep.evaluate('getComputedStyle(document.querySelector("#step-prep .hole, #step-prep .recess")).color')
                    assert hole == prep.evaluate('getComputedStyle(document.body).color'), f'{where}: the drawing does not follow the theme'
                    if width == 1280 and scheme == 'dark':
                        prep.evaluate('() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; }')
                        prep.click('#build-print')
                        prep.wait_for_function('window.printed === 1')
                        expect(prep.locator('#booklet .prep-entry svg')).to_have_count(entries[kind])
                        expect(prep.locator('#booklet .step >> nth=0 >> footer')).to_have_text(re.compile(r'^Prepared · Step 1 of \d+$'))
                        prep.emulate_media(media='print', color_scheme='dark')
                        faults = prep.evaluate(drawing_faults)
                        assert not faults, f'{where}, printed: {faults}'
                        ink = prep.evaluate('[...document.querySelectorAll("#booklet .face")].map((face) => [getComputedStyle(face).fill, getComputedStyle(face).stroke])')
                        assert ink == [['rgb(255, 255, 255)', 'rgb(0, 0, 0)']] * entries[kind], f'{where}: a printed drawing is not black on white: {ink}'
                        prep.evaluate('document.querySelector("#booklet .cover").remove()')
                        sheets = prep.locator('#booklet .sheet').count()
                        pages = len(re.findall(rb'/Type\s*/Page\b', prep.pdf(prefer_css_page_size=True)))
                        assert pages == sheets, f'{where}: {pages} pages for {sheets} steps'
                    prep.evaluate('localStorage.clear()')
                    prep.close()

        handy = browser.new_page(locale='en-GB', viewport={'width': 360, 'height': 760}, has_touch=True)
        handy.on('console', lambda m: m.type == 'error' and errors.append(m.text))
        handy.on('pageerror', lambda e: errors.append(str(e)))
        handy.goto(URL)
        handy.locator('#build').tap()
        expect(handy.locator('#build-bar')).to_be_visible()
        expect(handy.locator('.add-bar')).to_be_hidden()
        expect(handy.locator('.tabs [data-tab=parts]')).to_have_text('Steps')
        expect(handy.locator('.tabs [data-tab=edit]')).to_have_text('Step')
        handy.locator('#bar-step-next').tap()
        expect(handy.locator('#bar-step-of')).to_have_text(re.compile(r'^2 of \d+$'))
        handy.locator('#bar-step-next').tap()
        expect(handy.locator('#bar-step-next')).to_have_attribute('aria-disabled', 'true')
        off_bar_next = handy.evaluate(next_look, 'bar-step-next')
        assert off_bar_next['color'] != off_bar_next['background'] and off_bar_next['background'] != off_bar_next['accent'], f'Next in the phone bar on the last step is unreadable or still looks live: {off_bar_next}'
        handy.locator('.tabs [data-tab=edit]').tap()
        expect(handy.locator('#step-card')).to_be_visible()
        assert handy.evaluate('document.documentElement.scrollWidth') <= 360, 'at 360 px the build step scrolls sideways'
        handy.locator('#build').tap()
        expect(handy.locator('#build-bar')).to_be_hidden()
        handy.close()
        browser.close()
finally:
    server.terminate()

if errors:
    print('Console errors:', *errors, sep='\n  ')
    sys.exit(1)
print('UI test passed')
