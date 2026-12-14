// Read the declared endpoint classes of every relationship from the committed
// LinkML ontology text, without a YAML runtime dependency.
//
// The browser has to name a label when it creates a seed edge
// (`MATCH (a:From {id: ...}), (b:To {id: ...})`), and the declared classes and
// slots are in farmbot/ontology/farmbot.linkml.yaml. In LinkML a relationship
// is a slot listed under a class's `slots:` whose `range:` is another declared
// class, so a small line parser is enough. farmbot/test/screen.test.mjs checks
// the result against the full YAML parse used by the graph generator.

/**
 * @typedef {{ from: string, to: string }} RelationshipEndpoints
 */

/**
 * Parse relationship endpoints from a LinkML ontology YAML.
 *
 * @param {string} text LinkML ontology YAML.
 * @returns {Map<string, RelationshipEndpoints>}
 */
export function parseRelationshipEndpoints(text) {
  /** @type {Map<string, string[]>} */
  const classSlots = new Map();
  /** @type {Map<string, string>} */
  const slotRanges = new Map();

  let section = null;
  let currentClass = null;
  let inClassSlots = false;
  let currentSlot = null;

  for (const line of text.split(/\r?\n/)) {
    if (/^\s*#/.test(line) || line.trim() === '') continue;

    const topLevel = /^([A-Za-z_][\w-]*):(?:\s.*)?$/.exec(line);
    if (topLevel) {
      section = topLevel[1] === 'classes' || topLevel[1] === 'slots' ? topLevel[1] : null;
      currentClass = null;
      inClassSlots = false;
      currentSlot = null;
      continue;
    }

    if (section === 'classes') {
      const classMatch = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
      if (classMatch) {
        currentClass = classMatch[1];
        if (!classSlots.has(currentClass)) classSlots.set(currentClass, []);
        inClassSlots = false;
        continue;
      }
      if (!currentClass) continue;

      const inlineSlots = /^ {4}slots:\s*\[(.*)\]\s*$/.exec(line);
      if (inlineSlots) {
        for (const name of inlineSlots[1].split(',').map((s) => s.trim()).filter(Boolean)) {
          classSlots.get(currentClass).push(name);
        }
        inClassSlots = false;
        continue;
      }
      if (/^ {4}slots:\s*$/.test(line)) {
        inClassSlots = true;
        continue;
      }
      if (inClassSlots) {
        const item = /^ {6}-\s+(\S+)\s*$/.exec(line);
        if (item) {
          classSlots.get(currentClass).push(item[1]);
          continue;
        }
        if (/^ {4}[A-Za-z_][\w-]*:/.test(line)) inClassSlots = false;
      }
    } else if (section === 'slots') {
      const slotMatch = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(line);
      if (slotMatch) {
        currentSlot = slotMatch[1];
        continue;
      }
      if (!currentSlot) continue;

      const rangeMatch = /^ {4}range:\s*(\S+)\s*$/.exec(line);
      if (rangeMatch) {
        slotRanges.set(currentSlot, rangeMatch[1]);
      }
    }
  }

  const relationships = new Map();
  for (const [fromClass, slots] of classSlots) {
    for (const slotName of slots) {
      const range = slotRanges.get(slotName);
      if (!range || !classSlots.has(range)) continue;
      if (relationships.has(slotName)) {
        throw new Error(`duplicate relationship declaration ${slotName}`);
      }
      relationships.set(slotName, { from: fromClass, to: range });
    }
  }

  if (relationships.size === 0) {
    throw new Error('no relationship declarations found in the ontology');
  }
  return relationships;
}
