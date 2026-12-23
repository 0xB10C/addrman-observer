//! Reads Bitcoin Core's serialization format (src/serialize.h).

/// The error of a read past the end of the data.
pub const END_OF_DATA: &str = "unexpected end of data";

/// The largest CompactSize that Core reads with range checks (MAX_SIZE).
const MAX_SIZE: u64 = 0x0200_0000;

/// A cursor over the bytes of a file.
pub struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Reader<'a> {
        Reader { data, pos: 0 }
    }

    /// The number of bytes read so far.
    pub fn position(&self) -> usize {
        self.pos
    }

    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8], String> {
        if self.data.len() - self.pos < n {
            return Err(END_OF_DATA.to_string());
        }
        let bytes = &self.data[self.pos..self.pos + n];
        self.pos += n;
        Ok(bytes)
    }

    pub fn array<const N: usize>(&mut self) -> Result<[u8; N], String> {
        Ok(self.bytes(N)?.try_into().expect("N bytes"))
    }

    pub fn u8(&mut self) -> Result<u8, String> {
        Ok(self.array::<1>()?[0])
    }

    pub fn u16_be(&mut self) -> Result<u16, String> {
        Ok(u16::from_be_bytes(self.array()?))
    }

    pub fn u16_le(&mut self) -> Result<u16, String> {
        Ok(u16::from_le_bytes(self.array()?))
    }

    pub fn u32_le(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.array()?))
    }

    pub fn i32_le(&mut self) -> Result<i32, String> {
        Ok(i32::from_le_bytes(self.array()?))
    }

    pub fn u64_le(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.array()?))
    }

    pub fn i64_le(&mut self) -> Result<i64, String> {
        Ok(i64::from_le_bytes(self.array()?))
    }

    /// ReadCompactSize(): rejects non-canonical encodings, and, with
    /// `range_check`, sizes above MAX_SIZE.
    pub fn compact_size(&mut self, range_check: bool) -> Result<u64, String> {
        let size = match self.u8()? {
            n @ 0..=252 => u64::from(n),
            253 => {
                let n = u64::from(self.u16_le()?);
                if n < 253 {
                    return Err("non-canonical CompactSize".to_string());
                }
                n
            }
            254 => {
                let n = u64::from(self.u32_le()?);
                if n < 0x10000 {
                    return Err("non-canonical CompactSize".to_string());
                }
                n
            }
            255 => {
                let n = self.u64_le()?;
                if n < 0x1_0000_0000 {
                    return Err("non-canonical CompactSize".to_string());
                }
                n
            }
        };
        if range_check && size > MAX_SIZE {
            return Err(format!("CompactSize {size} exceeds the limit"));
        }
        Ok(size)
    }
}

/// Appends a CompactSize, e.g. the length of a byte vector.
pub fn write_compact_size(out: &mut Vec<u8>, n: usize) {
    if n < 253 {
        out.push(n as u8);
    } else if n <= 0xFFFF {
        out.push(253);
        out.extend_from_slice(&(n as u16).to_le_bytes());
    } else {
        out.push(254);
        out.extend_from_slice(&(n as u32).to_le_bytes());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compact_sizes() {
        let read = |bytes: &[u8]| Reader::new(bytes).compact_size(true);
        assert_eq!(read(&[0]), Ok(0));
        assert_eq!(read(&[252]), Ok(252));
        assert_eq!(read(&[253, 253, 0]), Ok(253));
        assert_eq!(read(&[254, 0, 0, 1, 0]), Ok(0x10000));
        assert!(read(&[253, 1, 0]).unwrap_err().contains("non-canonical"));
        assert!(read(&[254, 0, 0, 0, 3]).unwrap_err().contains("limit"));
        assert!(Reader::new(&[254, 0, 0, 0, 3]).compact_size(false).is_ok());
        assert_eq!(read(&[253, 1]), Err(END_OF_DATA.to_string()));
        for n in [0, 252, 253, 0xFFFF, 0x10000] {
            let mut out = Vec::new();
            write_compact_size(&mut out, n);
            assert_eq!(Reader::new(&out).compact_size(false), Ok(n as u64));
        }
    }
}
