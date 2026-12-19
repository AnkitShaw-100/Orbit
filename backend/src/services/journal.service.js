const prisma = require("../lib/prisma");
const ApiError = require("../utils/ApiError");

/**
 * The trading journal: a trader's own notes, the review half of learning to
 * trade. An entry is free-standing — it may name a symbol and point at a fill,
 * or neither — so a note can be about a trade, a setup, or just the day.
 */

// Tags are a small, deduped, lower-cased set — a handle for filtering later, not
// free text. Capped so one entry can't carry an unbounded list.
function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const cleaned = tags.map((tag) => String(tag).trim().toLowerCase()).filter(Boolean);
  return [...new Set(cleaned)].slice(0, 8);
}

// A symbol is stored upper-cased or not at all, whatever path set it.
function normalizeSymbol(symbol) {
  const value = String(symbol ?? "").trim().toUpperCase();
  return value || null;
}

function listJournal(userId) {
  return prisma.journalEntry.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
  });
}

async function createJournal(userId, { note, symbol = null, orderId = null, tags = [] }) {
  const text = String(note ?? "").trim();
  if (!text) throw ApiError.badRequest("A note can't be empty");

  return prisma.journalEntry.create({
    data: {
      userId,
      note: text,
      symbol: normalizeSymbol(symbol),
      orderId: orderId || null,
      tags: normalizeTags(tags),
    },
  });
}

async function updateJournal(userId, id, { note, symbol, tags }) {
  const existing = await prisma.journalEntry.findFirst({ where: { id, userId } });
  if (!existing) throw ApiError.notFound("No such note");

  const data = {};
  if (note !== undefined) {
    const text = String(note ?? "").trim();
    if (!text) throw ApiError.badRequest("A note can't be empty");
    data.note = text;
  }
  if (symbol !== undefined) data.symbol = normalizeSymbol(symbol);
  if (tags !== undefined) data.tags = normalizeTags(tags);
  if (Object.keys(data).length === 0) throw ApiError.badRequest("Nothing to change");

  return prisma.journalEntry.update({ where: { id }, data });
}

async function deleteJournal(userId, id) {
  const existing = await prisma.journalEntry.findFirst({ where: { id, userId } });
  if (!existing) throw ApiError.notFound("No such note");
  await prisma.journalEntry.delete({ where: { id } });
  return { id };
}

module.exports = { listJournal, createJournal, updateJournal, deleteJournal };
