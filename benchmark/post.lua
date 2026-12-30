-- Bodies of the scenarios that send data: wrk -s post.lua <url> -- <scenario>
function init(args)
  wrk.method = 'POST'
  wrk.headers['Content-Type'] = 'application/json'
  if args[1] == 'longlist' then
    local items = {}
    for i = 1, 1000 do items[i] = '{"sku":"A-' .. i .. '","qty":' .. (i % 9 + 1) .. '}' end
    wrk.body = '{"items":[' .. table.concat(items, ',') .. ']}'
  elseif args[1] == 'upload' then
    wrk.headers['Content-Type'] = 'multipart/form-data; boundary=XX'
    wrk.body = '--XX\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\nContent-Type: application/octet-stream\r\n\r\n'
      .. string.rep('a', 1024 * 1024) .. '\r\n--XX--\r\n'
  else
    wrk.body = '{"name":"Somchai Jaidee","email":"somchai@example.com","age":30,"items":[{"sku":"A-100","qty":2},{"sku":"B-200","qty":1},{"sku":"C-300","qty":5}]}'
  end
end
