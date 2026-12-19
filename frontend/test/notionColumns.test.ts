import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kindsOf, likely, type Role } from '../src/fusebox/notionColumns.ts';

const TASKS: Role[] = [
  { key: 'title', label: 'Name', types: ['title'] },
  { key: 'due', label: 'Due date', types: ['date'], called: ['due', 'deadline'] },
  { key: 'start', label: 'Start date', types: ['date'] },
  { key: 'status', label: 'Status', types: ['status', 'select', 'checkbox'] },
  { key: 'category', label: 'Category', types: ['select', 'multi_select'], called: ['task type', 'type'] },
  { key: 'priority', label: 'High priority', types: ['checkbox', 'select', 'status'], called: ['priority', 'urgent', 'important'] },
];

test("Notion's own tasks template fills itself in", () => {
  const columns = [
    { name: 'Task name', type: 'title' },
    { name: 'Status', type: 'status' },
    { name: 'Assignee', type: 'people' },
    { name: 'Due date', type: 'date' },
    { name: 'Priority', type: 'select' },
    { name: 'Task type', type: 'multi_select' },
    { name: 'Description', type: 'rich_text' },
  ];
  assert.deepEqual(likely(TASKS, columns), { title: 'Task name', status: 'Status', due: 'Due date', priority: 'Priority', category: 'Task type' });
});

test('a column of the wrong kind is never filled in, and nor is one nobody named', () => {
  assert.deepEqual(likely(TASKS, [{ name: 'Name', type: 'title' }, { name: 'Status', type: 'rich_text' }, { name: 'When', type: 'date' }]), { title: 'Name' });
});

test('each column is used once, by the one named after it', () => {
  const projects: Role[] = [
    { key: 'target', label: 'Target date', types: ['date'], called: ['due date'] },
    { key: 'due', label: 'Due date', types: ['date'] },
  ];
  assert.deepEqual(likely(projects, [{ name: 'Due Date', type: 'date' }]), { due: 'Due Date' });
});

test("the kinds are said in Notion's own names", () => {
  assert.equal(kindsOf(TASKS[1]), 'Date');
  assert.equal(kindsOf(TASKS[4]), 'Select or Multi-select');
  assert.equal(kindsOf(TASKS[3]), 'Status, Select or Checkbox');
});
