import { expect, test } from '@playwright/test'
import type { Locator, Page, TestInfo } from '@playwright/test'
import { Array } from 'effect'

const noMatches = 0
const singleVersion = 1
const releaseVersions = 2
const approvalNodeIndex = 1
const developmentVersion = '1.0.0'
const demoVersions = ['1.0.0', '2.0.0'] as const
type DemoVersion = (typeof demoVersions)[number]

const repositoryUrl = 'https://github.com/totto2727-org/template-vite-plus-lib'
const developmentTask = 'Add an add function and run its focused tests in the same checkout.'

const reportPageErrors = (page: Page): string[] => {
  const errors: string[] = []
  page.on('pageerror', (error) => {
    errors.push(error.message)
  })
  return errors
}

const chooseWorkflow = async (page: Page, name: string): Promise<void> => {
  const workflows = page.getByRole('navigation', { name: 'Registered workflows' })
  await workflows.getByRole('link', { name }).click()
}

const versionInput = (page: Page): Locator => page.getByLabel('Version', { exact: true })
const startButton = (page: Page): Locator => page.getByRole('button', { exact: true, name: 'Start run' })
const resumeButton = (page: Page): Locator => page.getByRole('button', { exact: true, name: 'Resume run' })

type DevelopmentControls = Readonly<{ repository: Locator; task: Locator; version: Locator }>
const developmentControls = (page: Page): DevelopmentControls => ({
  repository: page.getByRole('textbox', { exact: true, name: 'Public GitHub repository' }),
  task: page.getByRole('textbox', { exact: true, name: 'Development task' }),
  version: versionInput(page),
})

const fillDevelopmentForm = async ({ repository, task }: DevelopmentControls): Promise<void> => {
  await repository.fill(repositoryUrl)
  await task.fill(developmentTask)
}

const checkDevelopmentInputs = async (page: Page, controls: DevelopmentControls): Promise<void> => {
  const { repository, task, version } = controls
  await expect(repository).toBeVisible()
  await expect(task).toBeVisible()
  await fillDevelopmentForm(controls)
  await expect(repository).toHaveValue(repositoryUrl)
  await expect(task).toHaveValue(developmentTask)
  await expect(version.getByRole('option')).toHaveCount(singleVersion)
  await expect(version).toHaveValue(developmentVersion)
  await expect(startButton(page)).toBeEnabled()
}

const checkVersionAndFormReset = async (page: Page, controls: DevelopmentControls): Promise<void> => {
  const { repository, task, version } = controls
  await chooseWorkflow(page, 'Release checkpoint')
  await expect(repository).toHaveCount(noMatches)
  await expect(task).toHaveCount(noMatches)
  await expect(version.getByRole('option')).toHaveCount(releaseVersions)
  await version.selectOption('2.0.0')
  await chooseWorkflow(page, 'Pi development')
  await expect(repository).toHaveValue('')
  await expect(task).toHaveValue('')
  await expect(version).toHaveValue(developmentVersion)
}

const recordLayout = async (page: Page, info: TestInfo, image: string): Promise<void> => {
  const fitsViewport = await page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth)
  expect(fitsViewport).toBe(true)
  await page.screenshot({ fullPage: true, path: info.outputPath(image) })
}

test('development task inputs are usable without starting an agent', async ({ page }, info) => {
  const errors = reportPageErrors(page)
  await page.goto('/')
  await chooseWorkflow(page, 'Pi development')
  const controls = developmentControls(page)
  await checkDevelopmentInputs(page, controls)
  await checkVersionAndFormReset(page, controls)
  await fillDevelopmentForm(controls)
  await recordLayout(page, info, 'development-form.png')
  expect(errors).toStrictEqual([])
})

const persistedRuns = (page: Page): Locator => page.getByRole('list', { name: 'Persisted runs' })
const workflowGraph = (page: Page): Locator => page.getByLabel('Workflow graph', { exact: true })
const graphNodes = (page: Page): Locator => workflowGraph(page).getByRole('link')
const continuation = (page: Page, version: DemoVersion): Locator =>
  page.getByText(`Resume continues this run with ${version}.`, { exact: false })

const startAndWait = async (page: Page, version: DemoVersion): Promise<string> => {
  await page.goto('/')
  await expect(page.getByRole('heading', { exact: true, name: 'Overview' })).toBeVisible()
  await chooseWorkflow(page, 'Release checkpoint')
  await versionInput(page).selectOption(version)
  await startButton(page).click()
  await expect(page.getByText('Waiting for an explicit resume', { exact: true })).toBeVisible()
  await expect(continuation(page, version)).toBeVisible()
  const selected = persistedRuns(page).getByRole('link').and(page.locator('[aria-current=page]')).locator('code')
  // oxlint-disable-next-line unicorn/prefer-dom-node-text-content -- Use the rendered run label that the browser exposes to readers.
  return selected.innerText()
}

const activateNode = async (node: Locator, status: 'succeeded' | 'waiting'): Promise<void> => {
  await expect(node).toBeFocused()
  await node.press('Enter')
  await expect(node).toHaveAttribute('aria-current', 'true')
  await expect(node).toHaveAttribute('data-state', status)
}

const checkGraphKeyboard = async (page: Page): Promise<void> => {
  const nodes = graphNodes(page)
  const firstNode = nodes.first()
  await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'false')
  await firstNode.focus()
  await activateNode(firstNode, 'succeeded')
  await firstNode.focus()
  await page.keyboard.press('Tab')
  await activateNode(nodes.nth(approvalNodeIndex), 'waiting')
}

const checkCommittedState = async (
  page: Page,
  version: DemoVersion,
  status: 'approval' | 'completed',
): Promise<void> => {
  const state = page.getByRole('region', { exact: true, name: 'Committed run state' })
  await expect(state).toContainText(`"path": "${status}"`)
  await expect(state).toContainText(`"version": "${version}"`)
}

const findRun = (page: Page, runLabel: string): Locator =>
  persistedRuns(page).getByRole('link').filter({ hasText: runLabel })

const resumePersistedCheckpoint = async (page: Page, runLabel: string, version: DemoVersion): Promise<void> => {
  // Reloading leaves the checkpoint waiting for an explicit resume.
  await page.reload()
  await findRun(page, runLabel).click()
  await expect(continuation(page, version)).toBeVisible()
  await checkCommittedState(page, version, 'approval')
  await resumeButton(page).click()
  await expect(resumeButton(page)).toHaveCount(noMatches)
  await expect(page.getByRole('region', { name: 'Selected run' })).toContainText('Status: completed')
}

const checkCompletedRun = async (page: Page, runLabel: string, version: DemoVersion): Promise<void> => {
  // Re-open the same run by its rendered persisted identifier.
  await page.reload()
  const run = findRun(page, runLabel)
  await expect(run.getByText('completed', { exact: true })).toBeVisible()
  await run.click()
  await expect(graphNodes(page).last()).toHaveAttribute('data-state', 'succeeded')
  await checkCommittedState(page, version, 'completed')
  const events = page.getByRole('region', { name: 'Persisted events' })
  await expect(events.getByText(/run completed/iu)).toBeVisible()
}

test.describe('native checkpoint workflow without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  Array.forEach(demoVersions, (version) => {
    test(`${version} persists its checkpoint and resumes through the real Worker bindings`, async ({ page }, info) => {
      const errors = reportPageErrors(page)
      const runLabel = await startAndWait(page, version)
      await checkGraphKeyboard(page)
      await checkCommittedState(page, version, 'approval')
      await recordLayout(page, info, `${version}-waiting.png`)
      await resumePersistedCheckpoint(page, runLabel, version)
      await checkCompletedRun(page, runLabel, version)
      await recordLayout(page, info, `${version}-completed.png`)
      expect(errors, 'The browser must not have uncaught page errors').toStrictEqual([])
    })
  })
})
