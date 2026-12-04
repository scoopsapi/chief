//! Swap guard for Squads smart-account permissions (Chief's Danger Zone). NOT AUDITED. See ../README.md.
//!
//! Called by a Squads smart-account permission as its pre-hook and post-hook, with "pass inner instructions" on,
//! so it receives the swap instruction and every account the swap uses. It takes a before-and-after reading of the
//! swap's source and destination token accounts and refuses the swap unless the destination rose. On route_v2, when
//! Jupiter forwards the output to the optional second destination (account 7), that account is the one checked.
//!
//! Accounts (as Squads passes them):
//!   0  scratch: this program's account for the vault, address = PDA("guard", vault, bump), writable
//!   1  Squads' hook authority (2MTRji19...), which Squads signs for: proves the call comes from a Squads hook
//!   2  the stop flag: a token account that must hold 0 (the permission pins its address; an offline key mints 1
//!      to stop every permission that names it, and burns it to resume)
//!   3  this program (needed by the runtime for the call)
//!   4.. the swap's accounts, in Squads' compiled order
//! Data: [phase u8: 0 pre, 1 post] [bump u8] [max_source_per_swap u64, 0 = none] [min_seconds_between u32, 0 = none]
//!       then, from Squads: u32 count, and per instruction: program index u8, account indexes (u32 len + bytes),
//!       data (u32 len + bytes).
//! Init (top level, anyone may call; creates the empty scratch account for a vault):
//!   data [2, bump]; accounts [payer (signer, writable), scratch (writable), vault, system program].
#![no_std]

use pinocchio::{
    cpi::{invoke_signed, Seed, Signer},
    error::ProgramError,
    instruction::{InstructionAccount, InstructionView},
    no_allocator, nostd_panic_handler, program_entrypoint,
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    AccountView, Address, ProgramResult,
};

program_entrypoint!(process);
no_allocator!();
nostd_panic_handler!();

const JUPITER: [u8; 32] = addr("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const HOOK_AUTHORITY: [u8; 32] = addr("2MTRji19YQupkpha1Rki8xvoMtEQUfMn9FB1m93DaHj8");
const TOKEN: [u8; 32] = addr("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022: [u8; 32] = addr("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ROUTE_V2: [u8; 8] = [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14];
const SHARED_V2: [u8; 8] = [0xd1, 0x98, 0x53, 0x93, 0x7c, 0xfe, 0xd8, 0xe9];
const SCRATCH_LEN: usize = 96; // armed u8 | src 32 | dst 32 | src_pre u64 | dst_pre u64 | last_swap i64 | spare

// Errors (custom codes): which rule refused the swap.
const E_NOT_SQUADS_HOOK: u32 = 1;
const E_BAD_SCRATCH: u32 = 2;
const E_NOT_ONE_SWAP: u32 = 3;
const E_NOT_JUPITER: u32 = 4;
const E_UNKNOWN_LAYOUT: u32 = 5;
const E_BAD_TOKEN_ACCOUNT: u32 = 6;
const E_NOT_ARMED: u32 = 7;
const E_ACCOUNTS_CHANGED: u32 = 8;
const E_OUTPUT_DID_NOT_RISE: u32 = 9;
const E_SOURCE_OVER_LIMIT: u32 = 10;
const E_TOO_SOON: u32 = 11;
const E_BAD_DATA: u32 = 12;
const E_STOPPED: u32 = 13;

fn fail(code: u32) -> ProgramError { ProgramError::Custom(code) }

fn process(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    match data.first() {
        Some(0) | Some(1) => hook(program_id, accounts, data),
        Some(2) => init(program_id, accounts, data),
        _ => Err(fail(E_BAD_DATA)),
    }
}

/// Reads `n` bytes at `*at` and advances.
fn take<'a>(data: &'a [u8], at: &mut usize, n: usize) -> Result<&'a [u8], ProgramError> {
    let end = at.checked_add(n).ok_or(fail(E_BAD_DATA))?;
    let s = data.get(*at..end).ok_or(fail(E_BAD_DATA))?;
    *at = end;
    Ok(s)
}
fn u32_at(data: &[u8], at: &mut usize) -> Result<u32, ProgramError> {
    Ok(u32::from_le_bytes(take(data, at, 4)?.try_into().unwrap()))
}
fn u64_le(b: &[u8]) -> u64 { u64::from_le_bytes(b[..8].try_into().unwrap()) }

/// Amount of a token account (same offset for both token programs), after checking who owns it.
fn token_amount(a: &AccountView) -> Result<u64, ProgramError> {
    let owner = a.owner().as_ref();
    if owner != TOKEN && owner != TOKEN_2022 { return Err(fail(E_BAD_TOKEN_ACCOUNT)); }
    let d = a.try_borrow()?;
    if d.len() < 72 { return Err(fail(E_BAD_TOKEN_ACCOUNT)); }
    Ok(u64_le(&d[64..72]))
}

fn hook(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let mut at = 0;
    let fixed = take(data, &mut at, 1 + 1 + 8 + 4)?;
    let (phase, bump) = (fixed[0], fixed[1]);
    let max_source = u64_le(&fixed[2..10]);
    let min_gap = u32::from_le_bytes(fixed[10..14].try_into().unwrap()) as i64;
    if accounts.len() < 4 { return Err(fail(E_BAD_DATA)); }
    // Only a Squads hook can make this account a signer.
    if accounts[1].address().as_ref() != HOOK_AUTHORITY || !accounts[1].is_signer() {
        return Err(fail(E_NOT_SQUADS_HOOK));
    }
    // Exactly one inner instruction, and it is a Jupiter swap in a known layout.
    if u32_at(data, &mut at)? != 1 { return Err(fail(E_NOT_ONE_SWAP)); }
    let program_index = take(data, &mut at, 1)?[0] as usize;
    let n = u32_at(data, &mut at)? as usize;
    let idx = take(data, &mut at, n)?;
    let dlen = u32_at(data, &mut at)? as usize;
    let ix = take(data, &mut at, dlen)?;
    const BASE: usize = 4; // inner accounts start after the hook's own four
    let get = |i: usize| -> Result<usize, ProgramError> {
        let k = BASE + *idx.get(i).ok_or(fail(E_BAD_DATA))? as usize;
        if k >= accounts.len() { Err(fail(E_BAD_DATA)) } else { Ok(k) }
    };
    let p = BASE + program_index;
    if p >= accounts.len() || accounts[p].address().as_ref() != JUPITER { return Err(fail(E_NOT_JUPITER)); }
    let tag = ix.get(..8).ok_or(fail(E_UNKNOWN_LAYOUT))?;
    let (taker, src, dst) = if tag == ROUTE_V2 {
        let d2 = get(7)?;
        (get(0)?, get(1)?, if accounts[d2].address().as_ref() == JUPITER { get(2)? } else { d2 })
    }
        else if tag == SHARED_V2 { (get(1)?, get(2)?, get(5)?) }
        else { return Err(fail(E_UNKNOWN_LAYOUT)) };
    // The scratch account must be this program's account for this swap's trader (the vault).
    let vault = *accounts[taker].address();
    let expected = Address::create_program_address(&[b"guard", vault.as_ref(), &[bump]], program_id)
        .map_err(|_| fail(E_BAD_SCRATCH))?;
    if accounts[0].address() != &expected || !accounts[0].owned_by(program_id) || !accounts[0].is_writable()
        || accounts[0].data_len() < SCRATCH_LEN { return Err(fail(E_BAD_SCRATCH)); }
    let src_amount = token_amount(&accounts[src])?;
    let dst_amount = token_amount(&accounts[dst])?;
    let src_key = *accounts[src].address();
    let dst_key = *accounts[dst].address();
    let flag_amount = token_amount(&accounts[2])?;
    let now = Clock::get()?.unix_timestamp;
    let mut s = accounts[0].try_borrow_mut()?;
    if phase == 0 {
        if flag_amount != 0 { return Err(fail(E_STOPPED)); }
        let last = i64::from_le_bytes(s[81..89].try_into().unwrap());
        if min_gap > 0 && last != 0 && now < last.saturating_add(min_gap) { return Err(fail(E_TOO_SOON)); }
        s[0] = 1;
        s[1..33].copy_from_slice(src_key.as_ref());
        s[33..65].copy_from_slice(dst_key.as_ref());
        s[65..73].copy_from_slice(&src_amount.to_le_bytes());
        s[73..81].copy_from_slice(&dst_amount.to_le_bytes());
        return Ok(());
    }
    // Post: the same accounts as before the swap, the destination rose, the source fell by no more than allowed.
    if s[0] != 1 { return Err(fail(E_NOT_ARMED)); }
    if &s[1..33] != src_key.as_ref() || &s[33..65] != dst_key.as_ref() { return Err(fail(E_ACCOUNTS_CHANGED)); }
    let (src_pre, dst_pre) = (u64_le(&s[65..73]), u64_le(&s[73..81]));
    if dst_amount <= dst_pre { return Err(fail(E_OUTPUT_DID_NOT_RISE)); }
    let spent = src_pre.saturating_sub(src_amount);
    if max_source > 0 && spent > max_source { return Err(fail(E_SOURCE_OVER_LIMIT)); }
    s[0] = 0;
    s[81..89].copy_from_slice(&now.to_le_bytes());
    Ok(())
}

fn init(program_id: &Address, accounts: &mut [AccountView], data: &[u8]) -> ProgramResult {
    let bump = *data.get(1).ok_or(fail(E_BAD_DATA))?;
    if accounts.len() < 4 { return Err(fail(E_BAD_DATA)); }
    let (payer, scratch, vault, system) = (&accounts[0], &accounts[1], &accounts[2], &accounts[3]);
    let vault_key = *vault.address();
    let expected = Address::create_program_address(&[b"guard", vault_key.as_ref(), &[bump]], program_id)
        .map_err(|_| fail(E_BAD_SCRATCH))?;
    if scratch.address() != &expected { return Err(fail(E_BAD_SCRATCH)); }
    let lamports = Rent::get()?.try_minimum_balance(SCRATCH_LEN)?;
    // System program CreateAccount: tag 0 (u32), lamports u64, space u64, owner.
    let mut ix_data = [0u8; 52];
    ix_data[4..12].copy_from_slice(&lamports.to_le_bytes());
    ix_data[12..20].copy_from_slice(&(SCRATCH_LEN as u64).to_le_bytes());
    ix_data[20..52].copy_from_slice(program_id.as_ref());
    let metas = [InstructionAccount::new(payer.address(), true, true), InstructionAccount::new(scratch.address(), true, true)];
    let ix = InstructionView { program_id: system.address(), accounts: &metas, data: &ix_data };
    let seeds = [Seed::from(b"guard"), Seed::from(vault_key.as_ref()), Seed::from(core::slice::from_ref(&bump))];
    invoke_signed(&ix, &[payer, scratch, system], &[Signer::from(&seeds[..])])
}

/// Base58 decode at compile time (for the four fixed addresses above).
const fn addr(s: &str) -> [u8; 32] {
    const ALPHA: &[u8; 58] = b"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let b = s.as_bytes();
    let mut out = [0u8; 32];
    let mut i = 0;
    while i < b.len() {
        let mut v = 0usize;
        while ALPHA[v] != b[i] { v += 1; }
        let mut carry = v as u32;
        let mut j = 32;
        while j > 0 { j -= 1; carry += (out[j] as u32) * 58; out[j] = (carry & 0xff) as u8; carry >>= 8; }
        i += 1;
    }
    out
}
