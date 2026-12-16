import { digest } from './display.js';

const date = (row) => typeof row?.send_date === 'string' ? row.send_date : '';
const swipe = (row) => row?.swipe_id ?? 0;

export function floorRef(rows, index) {
    const row = rows[index];
    const sendDate = date(row);
    if (!row || row.is_system || !sendDate.trim() || sendDate.length > 200 || typeof row.mes !== 'string') return null;
    // 无稳定标识或同一发送时间重复时宁可拒绝，不猜是哪一楼。
    if (rows.filter(item => date(item) === sendDate).length !== 1) return null;
    const swipeId = swipe(row);
    if (!Number.isInteger(swipeId) || swipeId < 0 || swipeId > 10000) return null;
    return { index, sendDate, swipeId, isUser: !!row.is_user, contentVersion: digest([row.mes, row.name ?? '', row.extra?.type ?? '']) };
}

export function matchesFloor(rows, ref, action) {
    if (!ref || (action === 'roll' && ref.index !== rows.length - 1) || (action === 'delete' && ref.isUser)) return false;
    const current = floorRef(rows, ref.index);
    return !!current && current.sendDate === ref.sendDate && current.swipeId === ref.swipeId &&
        current.isUser === ref.isUser && current.contentVersion === ref.contentVersion;
}

// 回执已丢时只在短窗口内、快照仍匹配的情况下沿用原编号补投。
export function canRetryMissing(pending, observation, rows, now) {
    if (pending.action === 'tag') return false; // 未确认写回不得自动再次生成。
    return observation?.epoch === pending.epoch && now - pending.startedAt >= 0 &&
        now - pending.startedAt < 120000 && matchesFloor(rows, pending.ref, pending.action);
}
