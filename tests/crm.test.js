const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const vm = require("node:vm")
const path = require("node:path")

const source = fs.readFileSync(path.join(__dirname, "..", "script.js"), "utf8")

function contact(filename, tag = "contact/Client") {
  return {
    filename,
    title: filename.split("/").pop().replace(".md", ""),
    content: `---\ncategory: Client\nfrequency: Every week\nfrequency_key: week\nlast_contact: Never\ntags: ${tag}\n---\n# Contact\n\n## Tasks\n`,
  }
}

function setup({ notes = [], settings = {}, forms = [], choices = [], prompts = [] } = {}) {
  const messages = []
  const created = []
  const data = {
    settings,
    projectNotes: notes,
    projectNoteByFilename: (filename) => notes.find((note) => note.filename === filename),
  }
  const context = {
    DataStore: data,
    NotePlan: { htmlWindows: [] },
    CommandBar: {
      showOptions: async () => choices.shift(),
      showForm: async () => forms.shift(),
      prompt: async (...args) => { messages.push(args); return prompts.shift() },
    },
    CalendarItem: { create: (...args) => args },
    Calendar: { add: (item) => created.push(item) },
    console,
  }
  vm.createContext(context)
  vm.runInContext(source, context)
  return { context, data, messages, created }
}

test("custom date schedules the same local date in both reminder backends", async () => {
  for (const backend of ["Reminders", "NotePlan"]) {
    const note = contact("CRM/Alice.md")
    const { context, created } = setup({
      notes: [note],
      settings: { "crm-reminder-backend": backend },
      choices: [{ index: 0 }],
      forms: [
        { submitted: true, values: { when: "Choose a date", text: "Hello" } },
        { submitted: true, values: { date: "2028-02-29" } },
      ],
    })
    await context.setReminder()
    if (backend === "Reminders") {
      assert.equal(created.length, 1)
      assert.equal(context.formatDate(created[0][1]), "2028-02-29")
      assert.equal(created[0][0], "Alice: Hello")
    } else {
      assert.match(note.content, /\* \[ \] Alice: Hello >2028-02-29/)
    }
  }
})

test("invalid or cancelled custom dates do not create reminders", async () => {
  for (const result of [
    { submitted: true, values: { date: "2027-02-29" } },
    { submitted: false },
  ]) {
    const { context, created } = setup({
      notes: [contact("CRM/Alice.md")],
      choices: [{ index: 0 }],
      forms: [{ submitted: true, values: { when: "Choose a date" } }, result],
    })
    await context.setReminder()
    assert.equal(created.length, 0)
  }
})

test("preset reminder options still schedule reminders", async () => {
  const { context, created } = setup({
    notes: [contact("CRM/Alice.md")],
    choices: [{ index: 0 }],
    forms: [{ submitted: true, values: { when: "Today" } }],
  })
  await context.setReminder()
  assert.equal(created.length, 1)
  assert.equal(context.formatDate(created[0][1]), context.formatDate(new Date()))
})

test("recovery finds compatible notes by folder and prefix without duplicates", () => {
  const { context } = setup()
  const groups = context.findContactGroups([
    contact("Old/Alice.md", "[people/Client, people/Friend]"),
    contact("Old/Bob.md", "people/Client"),
    contact("Other/Carol.md"),
    contact("Work/Dan.md", "crm/people/Client"),
    { filename: "Old/Unrelated.md", content: "---\ntags: people/Client\n---\n# Unrelated" },
  ])
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), [
    { folder: "Old", tag: "people", count: 2 },
    { folder: "Other", tag: "contact", count: 1 },
    { folder: "Work", tag: "crm/people", count: 1 },
  ])
})

test("recovery switches settings only on confirmation and preserves notes", async () => {
  for (const confirmed of [0, 1]) {
    const old = contact("Old/Alice.md", "people/Client")
    const current = contact("CRM/Bob.md")
    const oldContent = old.content
    const { context, data } = setup({
      notes: [old, current],
      settings: { "crm-data-folder": "CRM", "crm-relationship-tag": "contact", other: "kept" },
      choices: [{ index: 1 }],
      prompts: [confirmed],
    })
    await context.recoverContacts()
    assert.equal(data.settings["crm-data-folder"], confirmed === 0 ? "Old" : "CRM")
    assert.equal(data.settings["crm-relationship-tag"], confirmed === 0 ? "people" : "contact")
    assert.equal(data.settings.other, "kept")
    assert.equal(old.content, oldContent)
    if (confirmed === 0) assert.equal(context.getRelationships()[0].name, "Alice")
  }
})

test("recovery leaves settings unchanged when no notes are found or selection is cancelled", async () => {
  for (const notes of [[], [contact("Old/Alice.md")]]) {
    const { context, data } = setup({
      notes,
      settings: { "crm-data-folder": "CRM" },
      choices: [null],
    })
    await context.recoverContacts()
    assert.equal(data.settings["crm-data-folder"], "CRM")
  }
})
