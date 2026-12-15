import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  createAutoRecenterPolicy,
  deleteAutoRecenterPolicy,
  fetchUserPositionsForPolicy,
  listAutoRecenterPolicies,
  updateAutoRecenterPolicy,
} from "../lib/tp-sl-api"

export function autoRecenterPoliciesQueryKey(address: string, positionId?: string | null) {
  return ["auto-recenter-policies", address.toLowerCase(), positionId ?? ""] as const
}

function userPositionsQueryKey(address: string) {
  return ["user-positions", address.toLowerCase()] as const
}

/**
 * The signed-in user's auto-recenter policies (`GET /tp-sl/policies`, SIWE
 * bearer required). Scoped by positionId when the panel has resolved one.
 */
export function useAutoRecenterPolicies(
  address: string | undefined,
  token: string | undefined,
  positionId?: string | null,
) {
  return useQuery({
    queryKey: autoRecenterPoliciesQueryKey(address ?? "", positionId),
    queryFn: ({ signal }) => listAutoRecenterPolicies(token as string, positionId ?? undefined, signal),
    enabled: Boolean(address && token),
    staleTime: 30_000,
  })
}

/** The wallet's indexed positions (public index read; no SIWE needed). */
export function useUserPositions(address: string | undefined) {
  return useQuery({
    queryKey: userPositionsQueryKey(address ?? ""),
    queryFn: ({ signal }) => fetchUserPositionsForPolicy(address as string, signal),
    enabled: Boolean(address),
    staleTime: 30_000,
  })
}

export function useAutoRecenterMutations(address: string | undefined, token: string | undefined) {
  const queryClient = useQueryClient()
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["auto-recenter-policies", (address ?? "").toLowerCase()] })

  const createMutation = useMutation({
    mutationFn: (payload: Parameters<typeof createAutoRecenterPolicy>[1]) =>
      createAutoRecenterPolicy(token as string, payload),
    onSuccess: invalidate,
  })
  const updateMutation = useMutation({
    mutationFn: (input: {
      readonly policyId: number
      readonly patch: Parameters<typeof updateAutoRecenterPolicy>[2]
    }) => updateAutoRecenterPolicy(token as string, input.policyId, input.patch),
    onSuccess: invalidate,
  })
  const deleteMutation = useMutation({
    mutationFn: (policyId: number) => deleteAutoRecenterPolicy(token as string, policyId),
    onSuccess: invalidate,
  })

  return { createMutation, updateMutation, deleteMutation }
}
