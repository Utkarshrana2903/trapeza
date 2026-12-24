-- KEYS[1]: rate limit sorted set key (e.g. "rl:merchant:<merchant_id>")
-- ARGV[1]: now_ms (integer epoch milliseconds)
-- ARGV[2]: window_ms (integer sliding window size in milliseconds)
-- ARGV[3]: limit (integer max requests per window)
-- ARGV[4]: member_id (unique request identifier)

local key = KEYS[1]
local now_ms = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member_id = ARGV[4]

local window_start = now_ms - window_ms
redis.call("ZREMRANGEBYSCORE", key, "-inf", window_start)

local current_count = tonumber(redis.call("ZCARD", key))

if current_count >= limit then
    local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
    local reset_ms = now_ms + window_ms
    if oldest and oldest[2] then
        reset_ms = tonumber(oldest[2]) + window_ms
    end
    return {0, 0, reset_ms, limit}
end

redis.call("ZADD", key, now_ms, member_id)
redis.call("PEXPIRE", key, window_ms + 1000)

local remaining = limit - (current_count + 1)
local reset_ms = now_ms + window_ms
return {1, remaining, reset_ms, limit}