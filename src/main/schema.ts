import { z } from "zod";
import { maxComment, maxNotes, type Batch, type ElementDetails } from "../shared";
import type { SavedWorkspace } from "./storage";
import { tabId } from "./tabs";
import { isLoopback, serverUrl, webNavigationAllowed } from "./urls";

const identifier = z.string().min(1);
const webUrl = z.string().refine(webNavigationAllowed);
const short = z.string().max(2048).nullable();
const source = z.object({
  functionName: short,
  fileName: short,
  lineNumber: z.int().nonnegative().nullable(),
  columnNumber: z.int().nonnegative().nullable(),
});

export const picked: z.ZodType<ElementDetails> = z.object({
  pageUrl: z.string().max(2048),
  pageTitle: short,
  tagName: z.string().trim().min(1).max(255),
  selector: short,
  htmlPreview: z.string().max(8000),
  componentName: short.catch(null),
  source: source.nullable().catch(null),
  styles: z.string().max(8000),
});

const destination = z.object({
  environmentId: identifier,
  threadId: identifier,
  projectId: identifier,
  project: z.string(),
  title: z.string(),
  branch: z.string().nullable(),
  status: z.string(),
  worktreePath: identifier.optional(),
});

const environment = z
  .object({
    id: identifier,
    name: identifier,
    customName: identifier.optional(),
    local: z.boolean(),
    origin: webUrl,
    secret: identifier.optional(),
    watched: z
      .array(webUrl.refine((value) => isLoopback(new URL(value).hostname)))
      .max(32)
      .default([]),
  })
  .refine((env) => {
    const url = new URL(env.origin);
    const loopback = isLoopback(url.hostname);
    return (
      env.origin === url.origin && (env.local ? loopback : loopback || url.protocol === "https:")
    );
  });

const server = z
  .object({
    port: z.int().min(1).max(65535),
    url: webUrl,
    pid: z.number().nullable(),
    processName: z.string().nullable(),
    threadId: identifier.nullable(),
    owner: z.enum(["terminal", "agent"]).nullable(),
    checkoutThreadId: identifier.optional(),
    inactive: z.enum(["settled", "removed"]).optional(),
  })
  .refine((server) => !!serverUrl(server.url, server.port));

const tab = z
  .object({
    id: identifier,
    environmentId: identifier,
    server,
    destination: destination.optional(),
    url: webUrl,
    title: z.string(),
    pinned: z.boolean(),
    online: z.boolean(),
    lastSeen: z.number(),
    viewport: z.enum(["fill", "desktop", "phone", "tablet"]),
    landscape: z.boolean(),
  })
  .refine(
    (tab) =>
      tab.id === tabId(tab.environmentId, tab.server) &&
      (!tab.destination ||
        (tab.destination.environmentId === tab.environmentId &&
          (!tab.server.threadId || tab.server.threadId === tab.destination.threadId))),
  );

export const savedWorkspace: z.ZodType<SavedWorkspace> = z
  .object({
    version: z.literal(2).optional(),
    environments: z.array(environment),
    tabs: z.array(tab),
    active: identifier.nullable(),
  })
  .refine((workspace) =>
    workspace.tabs.every((t) => workspace.environments.some((e) => e.id === t.environmentId)),
  );

export const savedBatches: z.ZodType<Batch[]> = z.array(
  z.object({
    id: z.uuid(),
    destination,
    sending: z.boolean().optional(),
    problem: z.string().optional(),
    notes: z
      .array(
        z.object({
          id: z.uuid(),
          tabId: identifier,
          element: picked,
          comment: z.string().min(1).max(maxComment),
          screenshot: z.string().startsWith("data:image/jpeg;base64,").optional(),
        }),
      )
      .min(1)
      .max(maxNotes),
  }),
);
