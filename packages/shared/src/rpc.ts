import { Rpc, RpcGroup } from "effect/unstable/rpc"
import { ListPoolsPayloadSchema, PoolListResponseSchema } from "./schema"

// Contract-only for now: no RpcServer/RpcClient is wired yet. The live
// transport is REST (Hono routes in apps/api) with these schemas decoded via
// the decode* helpers in ./schema. Revisit when the @effect/rpc server lands.

export const ListPools = Rpc.make("listPools", {
  payload: ListPoolsPayloadSchema,
  success: PoolListResponseSchema,
})

export const PoolsRpcGroup = RpcGroup.make(ListPools)
