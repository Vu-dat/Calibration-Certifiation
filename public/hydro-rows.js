'use strict';

// Move the existing nodes so edited fields, hidden columns and group titles stay together.
function installResultRows(editor, onMove = () => {}) {
    let drag = null;
    const selector = 'tr[data-measurement-row], tr[data-sort-row], [data-sort-card]';
    function gripRow(event) {
        const handle = event.target.closest('.hydro-grip');
        const row = handle?.closest(selector);
        if (row?.parentElement?.hasAttribute?.('data-sort-group') &&
            (handle.hasAttribute('data-move-group') || row.parentElement.rows.length === 1)) return row.parentElement;
        return row;
    }
    const notify = row => {
        onMove(row);
        editor.dispatchEvent(new Event('change', { bubbles: true }));
    };

    function segment(row) {
        const body = row.parentElement;
        let rows = [...body.querySelectorAll(row.tagName === 'TBODY' ? ':scope > tbody[data-sort-group]' : selector)];
        // The legacy editor shares a tbody across several independent parameter groups.
        if (body.id === 'calibration-table-body') {
            const index = rows.indexOf(row);
            const starts = rows.flatMap((item,i) => item.querySelector('.group-param-name') ? [i] : []);
            if (starts.length !== rows.length) {
                const first = starts.filter(i => i <= index).at(-1) ?? 0;
                rows = rows.slice(first, starts.find(i => i > index));
            }
        }
        return { rows, end: rows.at(-1)?.nextElementSibling || null };
    }

    function move(row, before) {
        const body = row.parentElement;
        const { rows } = segment(row);
        const first = rows[0];
        const newFirst = before === first ? row : row === first ? rows[1] : first;
        const merged = [...(first.cells || [])].filter(cell => cell.rowSpan > 1)
            .map(cell => [cell,cell.cellIndex]);
        body.insertBefore(row, before);
        if (newFirst && newFirst !== first) {
            for (const [cell,index] of merged) newFirst.insertBefore(cell,newFirst.cells[index] || null);
        }
    }

    function finish(commit) {
        if (!drag) return;
        const { row, body, next, id, frame } = drag;
        drag = null;
        cancelAnimationFrame(frame);
        if (editor.hasPointerCapture(id)) editor.releasePointerCapture(id);
        row.classList.remove('hydro-moving');
        row.style.removeProperty('transform');
        if (!editor.contains(row) || row.nextElementSibling === next) return;
        if (!commit) move(row, next);
        else notify(row);
    }

    function position() {
        const { row, body, y, offset } = drag;
        row.style.removeProperty('transform');
        const { rows, end } = segment(row);
        const bounds = { top:rows[0].getBoundingClientRect().top,
            bottom:rows.at(-1).getBoundingClientRect().bottom ?? body.getBoundingClientRect().bottom };
        const { height, top: originalTop } = row.getBoundingClientRect();
        const top = Math.max(bounds.top, Math.min(y - offset, bounds.bottom - height));
        const center = y - offset + height / 2;
        let before = end;
        for (const sibling of rows) {
            if (sibling === row) continue;
            const rect = sibling.getBoundingClientRect();
            const middle = rect.top + rect.height / 2;
            if (center < middle || (center === middle && rect.top < originalTop)) {
                before = sibling;
                break;
            }
        }
        if (before !== row.nextElementSibling) move(row, before);
        row.style.transform = 'translateY(' + (top - row.getBoundingClientRect().top) + 'px)';
    }

    function track() {
        if (!drag || !editor.contains(drag.row)) return finish(false);
        const { y, body } = drag;
        const bounds = body.getBoundingClientRect();
        const edge = 60;
        const speed = y < edge && bounds.top < 0 ? -12
            : y > innerHeight - edge && bounds.bottom > innerHeight ? 12 : 0;
        if (speed) {
            window.scrollBy(0, speed);
            position();
            drag.frame = requestAnimationFrame(track);
        } else drag.frame = 0;
    }

    editor.addEventListener('pointerdown', event => {
        const row = gripRow(event);
        if (!row || drag || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        // Capture on the stable container; the dragged row changes position in the DOM.
        editor.setPointerCapture(event.pointerId);
        drag = { row, body: row.parentElement, next: row.nextElementSibling,
            id: event.pointerId, offset: event.clientY - row.getBoundingClientRect().top,
            y: event.clientY, frame: 0 };
        row.classList.add('hydro-moving');
    });
    editor.addEventListener('pointermove', event => {
        if (event.pointerId !== drag?.id) return;
        drag.y = event.clientY;
        position();
        if (!drag.frame) drag.frame = requestAnimationFrame(track);
    });
    editor.addEventListener('pointerup', event => {
        if (event.pointerId === drag?.id) finish(true);
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
        editor.addEventListener(type, event => {
            if (event.pointerId === drag?.id) finish(false);
        });
    }
    window.addEventListener('blur', () => finish(false));
    document.addEventListener('keydown', event => {
        if (drag && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            finish(false);
        }
    }, true);
    editor.addEventListener('keydown', event => {
        const row = gripRow(event);
        if (!row || drag || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const up = event.key === 'ArrowUp';
        const { rows } = segment(row);
        const neighbor = rows[rows.indexOf(row) + (up ? -1 : 1)];
        if (!neighbor) return;
        move(row, up ? neighbor : neighbor.nextElementSibling);
        (row.querySelector('[data-move-group]') || row.querySelector('.hydro-grip')).focus();
        notify(row);
    });
}

if (typeof module !== 'undefined') module.exports = installResultRows;
else {
    const body = document.getElementById('calibration-table-body');
    function addHandles() {
        for (const row of body.rows) {
            if (!row.querySelector('.cal-point') || row.querySelector('.hydro-grip')) continue;
            row.dataset.sortRow = '';
            row.insertAdjacentHTML('afterbegin', resultGripCell());
        }
    }
    new MutationObserver(addHandles).observe(body,{childList:true});
    addHandles();
    installResultRows(document.getElementById('editor-view'), syncResultOrder);
}
