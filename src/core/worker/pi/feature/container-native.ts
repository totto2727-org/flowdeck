import { DurableObject } from 'cloudflare:workers'

// The Workspace mixin accepts a concrete constructor; Workerd's DurableObject is abstract.
export class NativeContainerObject<Environment> extends DurableObject<Environment> {}
