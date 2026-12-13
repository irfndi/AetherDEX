#!/usr/bin/env python3
"""Cross-check fixtures: transliteration of TickMath/SqrtPriceMath/fee formulas.
Stdlib only. Prints a table; asserts endpoint reproduction of TickMath constants."""
from fractions import Fraction

Q96 = 1 << 96
MIN_TICK, MAX_TICK = -887272, 887272
MIN_SQRT_PRICE = 4295128739
MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342

# TickMath.sol:78-100 magic constants, bit i (1..19) -> const (Q128.128 factors)
BITS = [
    (0x1, 0xfffcb933bd6fad37aa2d162d1a594001),
    (0x2, 0xfff97272373d413259a46990580e213a),
    (0x4, 0xfff2e50f5f656932ef12357cf3c7fdcc),
    (0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0),
    (0x10, 0xffcb9843d60f6159c9db58835c926644),
    (0x20, 0xff973b41fa98c081472e6896dfb254c0),
    (0x40, 0xff2ea16466c96a3843ec78b326b52861),
    (0x80, 0xfe5dee046a99a2a811c461f1969c3053),
    (0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4),
    (0x200, 0xf987a7253ac413176f2b074cf7815e54),
    (0x400, 0xf3392b0822b70005940c7a398e4b70f3),
    (0x800, 0xe7159475a2c29b7443b29c7fa6e889d9),
    (0x1000, 0xd097f3bdfd2022b8845ad8f792aa5825),
    (0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5),
    (0x4000, 0x70d869a156d2a1b890bb3df62baf32f7),
    (0x8000, 0x31be135f97d08fd981231505542fcfa6),
    (0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9),
    (0x20000, 0x5d6af8dedb81196699c329225ee604),
    (0x40000, 0x2216e584f5fa1ea926041bedfe98),
    (0x80000, 0x48a170391f7dc42444e8fa2),
]

def get_sqrt_price_at_tick(tick: int) -> int:
    assert MIN_TICK <= tick <= MAX_TICK, "InvalidTick"
    abs_tick = abs(tick)
    price = BITS[0][1] if abs_tick & 0x1 else (1 << 128)
    for bit, const in BITS[1:]:
        if abs_tick & bit:
            price = (price * const) >> 128
    if tick > 0:
        price = ((1 << 256) - 1) // price
    return (price + ((1 << 32) - 1)) >> 32

def mul_div(a, b, d): return (a * b) // d
def mul_div_up(a, b, d):
    q, r = divmod(a * b, d)
    return q + (1 if r else 0)
def div_up(x, y): return -(-x // y)

def price_x18(tick, invert=False):
    s = get_sqrt_price_at_tick(tick)
    if not invert:
        return mul_div(mul_div(s, s, Q96), 10**18, Q96)
    return mul_div(mul_div(Q96, Q96, s), 10**18, s)

def amount0_delta(sa, sb, liq, round_up):
    if sa > sb: sa, sb = sb, sa
    n1 = liq << 96
    n2 = sb - sa
    if round_up:
        return div_up(mul_div_up(n1, n2, sb), sa)
    return mul_div(n1, n2, sb) // sa

def amount1_delta(sa, sb, liq, round_up):
    diff = abs(sb - sa)
    return mul_div_up(liq, diff, Q96) if round_up else mul_div(liq, diff, Q96)

def fee(gross): return (gross * 10) // 10000

# --- self-checks against TickMath.sol constants (lines 31, 33) ---
assert get_sqrt_price_at_tick(0) == Q96, get_sqrt_price_at_tick(0)
assert get_sqrt_price_at_tick(MIN_TICK) == MIN_SQRT_PRICE
assert get_sqrt_price_at_tick(MAX_TICK) == MAX_SQRT_PRICE
ticks = [-887272, -1000, -1, 0, 1, 1000, 887272]
vals = [get_sqrt_price_at_tick(t) for t in ticks]
assert vals == sorted(vals) and len(set(vals)) == len(vals), "strict mono on sample"
print("TickMath transliteration reproduces MIN/MAX_SQRT_PRICE and tick 0 = Q96: OK")
print()
print("tick | sqrtPriceX96 | priceX18 | inverseX18 | float 1.0001**tick (playground.ts:275)")
for t in ticks:
    s = get_sqrt_price_at_tick(t)
    print(f"{t} | {s} | {price_x18(t)} | {price_x18(t, True)} | {1.0001 ** t:.10g}")
print()
print("fee fixtures (gross -> fee, net):")
for g in [0, 1, 999, 1000, 1999, 123456789, 10**18, 10**18 + 999]:
    print(f"{g} -> {fee(g)}, {g - fee(g)}")
print()
L = 1_000_000
sa, sb = get_sqrt_price_at_tick(0), get_sqrt_price_at_tick(1000)
print(f"amount deltas L={L}, sqrtA=tick0, sqrtB=tick1000:")
print(f"  amount0 roundUp={amount0_delta(sa, sb, L, True)} roundDown={amount0_delta(sa, sb, L, False)}")
print(f"  amount1 roundUp={amount1_delta(sa, sb, L, True)} roundDown={amount1_delta(sa, sb, L, False)}")
exact0 = Fraction(L * (sb - sa), sb) * Fraction(1 << 96, sa) / (1 << 96)  # L*(1/sqrtA-1/sqrtB) in Q96 units: L<<96*(sb-sa)/(sb*sa)
exact0 = Fraction((L << 96) * (sb - sa), sb * sa)
exact1 = Fraction(L * (sb - sa), Q96)
print(f"  exact amount0 = {float(exact0):.6f} (floor={exact0.numerator//exact0.denominator}, ceil={-(-exact0.numerator//exact0.denominator)})")
print(f"  exact amount1 = {float(exact1):.6f} (floor={exact1.numerator//exact1.denominator}, ceil={-(-exact1.numerator//exact1.denominator)})")
print()
print("mulDiv fixtures:")
for a, b, d in [(7, 3, 2), (10**30, 10**30, 7), (Q96, Q96, Q96)]:
    print(f"  mulDiv({a},{b},{d}) floor={mul_div(a,b,d)} ceil={mul_div_up(a,b,d)}")
print()
print("slippage min (v4-liquidity.ts:138-139 floor): expected=1000003, bps=50 ->",
      (1000003 * (10000 - 50)) // 10000)
print("maxUsableTick checks:")
for spacing in [1, 10, 60, 200]:
    mu = (MAX_TICK // spacing) * spacing
    print(f"  spacing={spacing}: maxUsable={mu}, minUsable={((MIN_TICK // spacing) * spacing) if MIN_TICK>=0 else -((-MIN_TICK)//spacing)*spacing} (trunc), rem={MAX_TICK-mu}")
