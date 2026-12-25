-- KEYS[1]: ip_attempts_key   (sliding window of recent payment attempts by IP)
-- KEYS[2]: ip_failures_key   (sliding window of recent failed attempts by IP)
-- KEYS[3]: card_failures_key (sliding window of recent failed attempts by card fingerprint)
-- ARGV[1]: now_ms
-- ARGV[2]: attempt_window_ms (e.g. 60000 for 1 min)
-- ARGV[3]: failure_window_ms (e.g. 300000 for 5 min)
-- ARGV[4]: member_id

local ip_attempts_key = KEYS[1]
local ip_failures_key = KEYS[2]
local card_failures_key = KEYS[3]

local now_ms = tonumber(ARGV[1])
local attempt_window_ms = tonumber(ARGV[2])
local failure_window_ms = tonumber(ARGV[3])
local member_id = ARGV[4]

-- Record current attempt on IP sliding window
redis.call("ZREMRANGEBYSCORE", ip_attempts_key, "-inf", now_ms - attempt_window_ms)
redis.call("ZADD", ip_attempts_key, now_ms, member_id)
redis.call("PEXPIRE", ip_attempts_key, attempt_window_ms + 5000)
local ip_attempts = tonumber(redis.call("ZCARD", ip_attempts_key))

-- Prune & count recent IP failures
redis.call("ZREMRANGEBYSCORE", ip_failures_key, "-inf", now_ms - failure_window_ms)
local ip_failures = tonumber(redis.call("ZCARD", ip_failures_key))

-- Prune & count recent card fingerprint failures
redis.call("ZREMRANGEBYSCORE", card_failures_key, "-inf", now_ms - failure_window_ms)
local card_failures = tonumber(redis.call("ZCARD", card_failures_key))

return {ip_attempts, ip_failures, card_failures}