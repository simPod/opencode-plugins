export type Relationships = {
  /** Place in a branch stack. Absent for a request outside a stack and when the chain is ambiguous. */
  branchPosition?: number
  /** Open prerequisites that must merge first. Absent when the provider data is incomplete. */
  remaining?: number
  blocksOpenRequest?: true
}
